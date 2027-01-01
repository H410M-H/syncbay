/**
 * Syncbay PaaS — Unified Runner Driver Subsystem
 *
 * Implements extensible runner drivers for hybrid compute execution:
 * 1. WebhookRunnerDriver: Authenticated HTTP/SSE dispatch with HMAC SHA-256 verification.
 * 2. QueueRunnerDriver: Asynchronous DB/Prisma job queue for long-running builds without serverless timeouts.
 * 3. SshRunnerDriver: Remote command execution and container process management on custom Linux nodes.
 * 4. LocalRunnerDriver: In-process simulated runner for fast local testing.
 * 5. RunnerDriverFactory: Pluggable factory for instantiating drivers by type.
 */

import crypto from "node:crypto";
import { exec } from "node:child_process";
import { promisify } from "node:util";
import { logEventBus } from "../telemetry/event-bus";
import { dockerVolumeArgs, type VolumePayload } from "@/lib/orchestrator/volume-payload";
import { missingRunnerSecretMessage, missingRunnerUrlMessage, normalizeRunnerDriver, RunnerConfigError, unknownDriverMessage } from "./runner-config";
import { parseRunnerPool } from "./runner-pool";
import { readRunnerSecret } from "./runner-secret";
import { resolveTierCaps, type InstanceType, type TierEnforcementMode } from "@/lib/tiers";

const execAsync = promisify(exec);

// ─── ERROR TYPES ─────────────────────────────────────────────────────────────

export class RunnerDriverError extends Error {
  public readonly code: string;
  public readonly driverType?: RunnerDriverType;

  constructor(message: string, codeOrDriverType: string = "RUNNER_DRIVER_ERROR", driverType?: RunnerDriverType) {
    super(message);
    this.name = "RunnerDriverError";
    if (["webhook", "queue", "ssh"].includes(codeOrDriverType)) {
      this.code = "RUNNER_DRIVER_ERROR";
      this.driverType = codeOrDriverType as RunnerDriverType;
    } else {
      this.code = codeOrDriverType;
      this.driverType = driverType;
    }
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class AuthenticationError extends RunnerDriverError {
  constructor(message: string = "HMAC authentication verification failed") {
    super(message, "AUTHENTICATION_ERROR");
    this.name = "AuthenticationError";
  }
}

export class TimeoutError extends RunnerDriverError {
  constructor(message: string = "Operation timed out") {
    super(message, "TIMEOUT_ERROR");
    this.name = "TimeoutError";
  }
}

// ─── CORE INTERFACE TYPES ────────────────────────────────────────────────────

export type RunnerDriverType = "webhook" | "queue" | "ssh" | "local";

export type RunnerBuildStatus =
  | "QUEUED"
  | "BUILDING"
  | "DEPLOYING"
  | "ACTIVE"
  | "FAILED"
  | "CANCELLED";

export interface BuildDispatchParams {
  deploymentId: string;
  buildId: string;
  serviceId: string;
  serviceName: string;
  repoUrl?: string;
  branch?: string;
  commitSha?: string;
  commitMessage?: string;
  rootDir?: string;
  buildCommand?: string;
  startCommand?: string;
  dockerfile?: string;
  prebuiltImage?: string;
  prebuiltTarball?: { url: string; sha256: string; sizeBytes: number; commitSha?: string; nodeMajor?: number; arch?: string };
  port?: number;
  hostPort?: number;
  containerPort?: number;
  targetPort?: number;
  /** Path the runner's start-up probe checks (the service's health check path; default /health). */
  healthCheckPath?: string;
  cleanBuild?: boolean;
  environmentVariables?: Record<string, string>;
  /** Managed databases in the service's environment; the runner joins them to the service network. */
  databaseIds?: string[];
  /** Team E: Volume rows mounted by the runner (named Docker volume or native bind dir). */
  volumes?: VolumePayload[];
  subdomain?: string;
  callbackUrl?: string;
  /** Instance tier + rollout flag; caps apply only under enforce (see tiers.ts). */
  instanceType?: InstanceType;
  tierEnforcement?: TierEnforcementMode;
  tierGrandfathered?: boolean;
  /** Queue priority (higher first); prebuilt/production outrank previews. */
  priority?: number;
  /** Desired replica count (spread across pool runners when >1). */
  replicas?: number;
  onLog?: (line: string) => void;
}

export interface BuildDispatchResult {
  jobId: string;
  driverType: RunnerDriverType;
  status: RunnerBuildStatus;
  streamUrl?: string;
  containerId?: string;
  assignedPort?: number;
  metadata?: Record<string, any>;
}

export interface BuildStatusResult {
  jobId: string;
  status: RunnerBuildStatus;
  exitCode?: number;
  containerId?: string;
  port?: number;
  url?: string;
  startedAt?: Date | string;
  completedAt?: Date | string;
  errorMessage?: string;
  logs?: string[];
  /** Runner-reported flags, e.g. `simulated` (no real process) or `healthVerifiedByRunner`. */
  metadata?: Record<string, any>;
}

export interface StopContainerParams {
  containerId: string;
  serviceId?: string;
  signal?: "SIGTERM" | "SIGKILL";
  timeoutSeconds?: number;
}

export interface StopContainerResult {
  containerId: string;
  stopped: boolean;
  releasedPort?: number;
  durationMs?: number;
  message?: string;
  /** Pull mode: the stop was queued for the hosting runner rather than executed synchronously. */
  queued?: boolean;
}

export interface RestartContainerResult {
  restarted: boolean;
  /** The instance id after the restart (a native process gets a new `proc_<pid>`). */
  containerId: string;
  port?: number;
  queued?: boolean;
  message?: string;
}

export interface RunnerDriver {
  readonly type: RunnerDriverType;
  dispatchBuild(params: BuildDispatchParams): Promise<BuildDispatchResult>;
  checkStatus(jobId: string, options?: { sinceLogCount?: number }): Promise<BuildStatusResult>;
  stopContainer(containerId: string, options?: Partial<StopContainerParams>): Promise<StopContainerResult>;
  /** Stops then starts the same image/process (also revives a stopped instance when the runner kept its launch spec). */
  restartContainer?(containerId: string): Promise<RestartContainerResult>;
}

// ─── HMAC CRYPTOGRAPHIC UTILITIES ───────────────────────────────────────────

export interface HmacSignatureResult {
  signature: string;
  timestamp: string;
  headerValue: string;
}

export interface HmacVerificationOptions {
  timestamp?: string | number;
  toleranceMs?: number; // Defaults to 300,000 ms (5 minutes)
}

/**
 * Normalizes payload string for HMAC hashing.
 */
function canonicalizePayload(payload: string | object): string {
  if (typeof payload === "string") {
    return payload;
  }
  return JSON.stringify(payload);
}

/**
 * Generates an HMAC SHA-256 signature for runner requests.
 * Format: sha256=<hex_digest>
 * Signed content: `${timestamp}.${payload}`
 */
export function generateHmacSignature(
  payload: string | object,
  secret: string,
  timestampInput?: string | number
): HmacSignatureResult {
  if (!secret) {
    throw new RunnerDriverError("HMAC secret must not be empty", "INVALID_CONFIG");
  }

  const timestamp = timestampInput !== undefined ? String(timestampInput) : Date.now().toString();
  const rawBody = canonicalizePayload(payload);
  const dataToSign = `${timestamp}.${rawBody}`;

  const hmac = crypto.createHmac("sha256", secret);
  hmac.update(dataToSign);
  const signature = hmac.digest("hex");

  return {
    signature,
    timestamp,
    headerValue: `sha256=${signature}`,
  };
}

/**
 * Verifies an HMAC SHA-256 signature using timing-safe equal comparison.
 * Protects against timing attacks and replay attacks (via timestamp tolerance).
 */
export function verifyHmacSignature(
  payload: string | object,
  signatureHeader: string,
  secret: string,
  options: HmacVerificationOptions = {}
): boolean {
  if (!signatureHeader || !secret) {
    return false;
  }

  const toleranceMs = options.toleranceMs ?? 300000; // 5 min default

  // Extract raw hex from "sha256=<hex>" or plain "<hex>"
  let providedHex = signatureHeader.trim();
  if (providedHex.startsWith("sha256=")) {
    providedHex = providedHex.slice(7).trim();
  }

  // Validate hex format
  if (!/^[0-9a-fA-F]{64}$/.test(providedHex)) {
    return false;
  }

  // Verify timestamp tolerance if timestamp provided
  if (options.timestamp !== undefined) {
    const tsNumber = Number(options.timestamp);
    if (isNaN(tsNumber)) {
      return false;
    }
    const age = Math.abs(Date.now() - tsNumber);
    if (age > toleranceMs) {
      return false; // Expired / replay attack defense
    }
  }

  const timestampStr = options.timestamp !== undefined ? String(options.timestamp) : "";
  const rawBody = canonicalizePayload(payload);

  // If timestamp was provided, sign `${timestamp}.${rawBody}`
  // If no timestamp was provided, fall back to signing `${rawBody}` or checking both
  let expectedHex: string;
  if (timestampStr) {
    const hmac = crypto.createHmac("sha256", secret);
    hmac.update(`${timestampStr}.${rawBody}`);
    expectedHex = hmac.digest("hex");
  } else {
    const hmac = crypto.createHmac("sha256", secret);
    hmac.update(rawBody);
    expectedHex = hmac.digest("hex");
  }

  try {
    const bufProvided = Buffer.from(providedHex, "hex");
    const bufExpected = Buffer.from(expectedHex, "hex");

    if (bufProvided.length !== bufExpected.length) {
      return false;
    }

    return crypto.timingSafeEqual(bufProvided, bufExpected);
  } catch {
    return false;
  }
}

// ─── CANONICAL REQUEST SIGNING (control plane → runner daemon) ───────────────

/**
 * Resolves the shared runner HMAC secret (RUNNER_WEBHOOK_SECRET → RUNNER_SECRET →
 * SYNCBAY_WEBHOOK_SECRET, see runner-secret.ts). In production a missing secret is a hard
 * AuthenticationError; outside production a well-known dev default keeps local setups working.
 */
export function resolveRunnerSecret(): string {
  const secret = readRunnerSecret();
  if (secret) return secret;
  // Actionable: says which setting is missing where (see runner-config.ts), never a value.
  throw new AuthenticationError(missingRunnerSecretMessage());
}

/** Generates a fresh request nonce: 16 random bytes, hex-encoded (32 chars). */
export function generateRequestNonce(): string {
  return crypto.randomBytes(16).toString("hex");
}

/**
 * Signs a runner request over the canonical string `${ts}.${nonce}.${METHOD}.${path}.${body}`.
 * `path` is the URL pathname (no query, no runner base path). For GET requests the
 * body is the canonical job id. `nonce` is 16 random bytes (hex) sent as `X-Syncbay-Nonce`;
 * the runner remembers every accepted nonce for the timestamp window, so a signed request
 * (any method) is single-use. Call it once per attempt so every retry carries a fresh
 * timestamp and nonce.
 */
export function signRequest(
  secret: string,
  method: string,
  path: string,
  body: string = "",
  timestampInput?: string | number,
  nonceInput?: string
): HmacSignatureResult & { nonce: string; headers: Record<string, string> } {
  if (!secret) {
    throw new RunnerDriverError("HMAC secret must not be empty", "INVALID_CONFIG");
  }
  const timestamp = timestampInput !== undefined ? String(timestampInput) : Date.now().toString();
  const nonce = nonceInput ?? generateRequestNonce();
  const signature = crypto
    .createHmac("sha256", secret)
    .update(`${timestamp}.${nonce}.${method.toUpperCase()}.${path}.${body}`)
    .digest("hex");
  const headerValue = `sha256=${signature}`;
  return {
    signature,
    timestamp,
    nonce,
    headerValue,
    headers: { "X-Syncbay-Signature": headerValue, "X-Syncbay-Timestamp": timestamp, "X-Syncbay-Nonce": nonce },
  };
}

// ─── RETRY / BACKOFF ─────────────────────────────────────────────────────────

const RETRY_MAX_ATTEMPTS = 4;
const RETRY_BASE_DELAY_MS = 500;
const RETRY_MAX_DELAY_MS = 8000;

/**
 * Exponential backoff with "equal jitter": base·2^attempt capped at 8 s, then a random
 * value in [delay/2, delay] so concurrent retries against a reconnecting tunnel spread out.
 */
export function computeBackoffDelay(
  attempt: number,
  baseMs: number = RETRY_BASE_DELAY_MS,
  capMs: number = RETRY_MAX_DELAY_MS,
  random: () => number = Math.random
): number {
  const exp = Math.min(capMs, baseMs * 2 ** attempt);
  return Math.round(exp / 2 + random() * (exp / 2));
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Status-poll timing, aligned with the engine's 15 s lease-renew cadence and the
 * 90 s orchestrator lease: one poll is at most 2 attempts x 5 s (body included,
 * see boundResponseBody) + one jittered backoff, so a poll can never starve the
 * lease renewal that shares its loop.
 */
export const STATUS_POLL_TIMEOUT_MS = 5000;
export const STATUS_POLL_MAX_ATTEMPTS = 2;

/** Engine-level delay before the next status poll after `consecutiveErrors` failures: 1 s, 2 s, 4 s ... capped at 15 s, equal-jittered so resumes spread out instead of hammering a saturated runner every second. */
export function pollBackoffDelay(consecutiveErrors: number, random: () => number = Math.random): number {
  return computeBackoffDelay(Math.max(0, consecutiveErrors - 1), 1000, 15_000, random);
}

/**
 * Poll failures that retrying cannot fix (bad HMAC, unknown job, malformed
 * request): the engine must fail fast instead of polling a terminal error
 * until the poll budget / stuck timeout. Transient gateway/tunnel/network
 * errors are NOT terminal.
 */
export function isTerminalPollError(err: any): boolean {
  if (!err) return false;
  if (err instanceof AuthenticationError || err.code === "AUTHENTICATION_ERROR") return true;
  const m = /\(HTTP (400|401|403|404|410|422)\)/.exec(String(err.message || ""));
  return Boolean(m);
}

/**
 * Bounds response-body reads by the same deadline as the fetch itself. The
 * abort timer used to be cleared as soon as headers arrived, so a runner that
 * sent headers then stalled the body hung the poll (and its heartbeat/lease
 * renewal) indefinitely. Wrapping the body readers races them against the
 * deadline and aborts the underlying request when it passes.
 */
export function boundResponseBody<T extends Response>(response: T, controller: AbortController, deadlineAt: number): T {
  const remaining = Math.max(0, deadlineAt - Date.now());
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      const err = new Error("response body timed out");
      err.name = "AbortError";
      reject(err);
    }, remaining);
    (timer as any)?.unref?.();
  });
  deadline.catch(() => undefined); // a body nobody reads must not reject unhandled
  for (const method of ["text", "json", "arrayBuffer", "blob"] as const) {
    const original = (response as any)[method];
    if (typeof original !== "function") continue;
    (response as any)[method] = async (...args: any[]) => {
      try {
        return await Promise.race([original.apply(response, args), deadline]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    };
  }
  return response;
}

// Cloudflare tunnel errors (520-530) and gateway errors (408, 429, 502, 503, 504)
// are transient while a tunnel connection or worker is being allocated.
const TRANSIENT_STATUS_CODES = new Set([408, 429, 502, 503, 504, 520, 521, 522, 523, 524, 525, 526, 530]);

// ─── DRIVER LOG FAN-OUT ──────────────────────────────────────────────────────

export function classifyLogLine(line: string): "stdout" | "stderr" | "system" {
  const t = line.trim();
  if (/\[(build|app):error\]|\[app:stderr\]|\[error\]|^Error:/i.test(t)) return "stderr";
  if (t.startsWith("[")) return "system";
  return "stdout";
}

/**
 * Common driver log sink. When the caller supplied `onLog` (the engine does, and it
 * publishes to logEventBus itself with its own stream classification) the line is passed
 * through unchanged; otherwise it is published straight to logEventBus for the deployment.
 */
function emitLog(params: Pick<BuildDispatchParams, "deploymentId" | "onLog">, line: string): void {
  if (params.onLog) {
    params.onLog(line);
    return;
  }
  if (params.deploymentId) {
    logEventBus.publish(params.deploymentId, { stream: classifyLogLine(line), message: line });
  }
}

// ─── STATUS MAPPING HELPERS ──────────────────────────────────────────────────

export function mapWebhookStatus(statusStr: string): RunnerBuildStatus {
  const s = String(statusStr || "").toUpperCase();
  switch (s) {
    case "QUEUED":
    case "PENDING":
      return "QUEUED";
    case "BUILDING":
    case "RUNNING":
      return "BUILDING";
    case "DEPLOYING":
    case "PROVISIONING":
      return "DEPLOYING";
    case "ACTIVE":
    case "SUCCEEDED":
    case "SUCCESS":
    case "READY":
      return "ACTIVE";
    case "FAILED":
    case "ERROR":
    case "CRASHED":
      return "FAILED";
    case "CANCELLED":
    case "STOPPED":
    case "SUPERSEDED":
      return "CANCELLED";
    default:
      return "BUILDING";
  }
}

export function mapPrismaBuildStatus(statusStr: string): RunnerBuildStatus {
  const s = String(statusStr || "").toUpperCase();
  switch (s) {
    case "QUEUED":
      return "QUEUED";
    case "RUNNING":
    case "BUILDING":
      return "BUILDING";
    case "DEPLOYING":
      return "DEPLOYING";
    case "SUCCEEDED":
    case "ACTIVE":
      return "ACTIVE";
    case "FAILED":
    case "CRASHED":
      return "FAILED";
    case "CANCELLED":
    case "SUPERSEDED":
    case "SLEEPING":
      return "CANCELLED";
    default:
      return "QUEUED";
  }
}

export function mapDockerStatus(state: {
  Status?: string;
  Running?: boolean;
  ExitCode?: number;
  Dead?: boolean;
  OOMKilled?: boolean;
}): RunnerBuildStatus {
  if (!state) return "FAILED";
  if (state.Dead || state.OOMKilled) return "FAILED";

  const status = (state.Status || "").toLowerCase();

  if (state.Running || status === "running") {
    return "ACTIVE";
  }
  if (status === "created" || status === "restarting") {
    return "DEPLOYING";
  }
  if (status === "exited") {
    return state.ExitCode === 0 ? "ACTIVE" : "FAILED";
  }
  if (status === "paused" || status === "removing") {
    return "CANCELLED";
  }
  if (status === "dead") {
    return "FAILED";
  }

  return "FAILED";
}

function sanitizeErrorText(rawText: string, status?: number): string {
  const trimmed = (rawText || "").trim();
  if (!trimmed) {
    return status === 530
      ? "Cloudflare origin/tunnel connection failed (HTTP 530)"
      : status
      ? `Upstream error (HTTP ${status})`
      : "runner unreachable";
  }
  if (/<html|<!DOCTYPE/i.test(trimmed)) {
    const titleMatch = trimmed.match(/<title[^>]*>([^<]+)<\/title>/i);
    if (titleMatch && titleMatch[1]) {
      return titleMatch[1].trim();
    }
    const h1Match = trimmed.match(/<h1[^>]*>([^<]+)<\/h1>/i);
    if (h1Match && h1Match[1]) {
      return h1Match[1].trim();
    }
    return status === 530
      ? "Cloudflare origin/tunnel connection failed (HTTP 530)"
      : `Upstream error (HTTP ${status || 500})`;
  }
  return trimmed;
}

// ─── 1. REST WEBHOOK RUNNER DRIVER ───────────────────────────────────────────

export interface WebhookRunnerDriverConfig {
  runnerUrl: string;
  webhookSecret: string;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
  statusPollingIntervalMs?: number;
  /** Total attempts per request (default 4). */
  maxAttempts?: number;
  /** Base delay for exponential backoff (default 500 ms, capped at 8 s). */
  retryBaseDelayMs?: number;
}

interface SignedRequestSpec {
  method: "GET" | "POST";
  /** Runner API pathname, e.g. `/api/builds`. Signed verbatim unless `signPath` is set. */
  path: string;
  /** Pathname used in the signature when `path` carries a query string (the runner verifies the pathname). */
  signPath?: string;
  /** Per-request attempt cap (status polls retry less: the engine poll loop is the retry). */
  maxAttempts?: number;
  /** Per-request timeout override (status polls fail fast instead of stacking 15 s attempts). */
  timeoutMs?: number;
  /** Request body sent on the wire (POST only). */
  body?: string;
  /** Body used in the canonical signature; defaults to `body` (GET: the job id). */
  signBody?: string;
  onRetry?: (message: string) => void;
}

/** Undici collapses network failures to "fetch failed"; surface the cause code (ECONNRESET etc.). */
export function describeFetchError(err: any): string {
  const cause = err?.cause;
  const code = cause?.code || err?.code;
  const causeMessage = cause?.message && cause.message !== err?.message ? cause.message : undefined;
  const base = err?.message || "runner request failed";
  const detail = [code, causeMessage].filter(Boolean).join(": ");
  return detail ? `${base} (${detail})` : base;
}

export class WebhookRunnerDriver implements RunnerDriver {
  public readonly type: RunnerDriverType = "webhook";
  public readonly runnerUrl: string;
  public readonly webhookSecret: string;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly maxAttempts: number;
  private readonly retryBaseDelayMs: number;

  constructor(config: WebhookRunnerDriverConfig) {
    if (!config?.runnerUrl) {
      throw new RunnerDriverError("runnerUrl is required for WebhookRunnerDriver", "INVALID_CONFIG", "webhook");
    }
    if (!config?.webhookSecret) {
      throw new RunnerDriverError("webhookSecret is required for WebhookRunnerDriver", "INVALID_CONFIG", "webhook");
    }

    let url = config.runnerUrl.trim().replace(/\/+$/, "");
    if (!url.startsWith("http://") && !url.startsWith("https://")) {
      url = url.includes("localhost") || url.includes("127.0.0.1") ? `http://${url}` : `https://${url}`;
    }
    this.runnerUrl = url;
    this.webhookSecret = config.webhookSecret;
    this.timeoutMs = config.timeoutMs ?? 15000;
    this.fetchFn = config.fetchFn ?? globalThis.fetch;
    this.maxAttempts = Math.max(1, config.maxAttempts ?? RETRY_MAX_ATTEMPTS);
    this.retryBaseDelayMs = config.retryBaseDelayMs ?? RETRY_BASE_DELAY_MS;
  }

  /**
   * Sends a signed request, re-signing with a fresh timestamp on every attempt and backing
   * off exponentially (with jitter) on transient Cloudflare/gateway statuses and network errors.
   * Returns the first non-transient response, or the last response once attempts run out.
   * Network errors on the final attempt are rethrown.
   */
  private async signedRequest(spec: SignedRequestSpec): Promise<Response> {
    const signBody = spec.signBody ?? spec.body ?? "";
    let lastError = "";

    const maxAttempts = Math.max(1, spec.maxAttempts ?? this.maxAttempts);
    const timeoutMs = spec.timeoutMs ?? this.timeoutMs;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const isLastAttempt = attempt === maxAttempts - 1;
      const { headers } = signRequest(this.webhookSecret, spec.method, spec.signPath ?? spec.path, signBody);
      const controller = new AbortController();
      const deadlineAt = Date.now() + timeoutMs;
      const timeout = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await this.fetchFn(`${this.runnerUrl}${spec.path}`, {
          method: spec.method,
          headers: spec.method === "POST" ? { "Content-Type": "application/json", ...headers } : headers,
          body: spec.method === "POST" ? spec.body : undefined,
          signal: controller.signal,
        });
        // The deadline covers the body too, not just the headers.
        boundResponseBody(response, controller, deadlineAt);
        if (!TRANSIENT_STATUS_CODES.has(response.status) || isLastAttempt) {
          return response;
        }
        const rawErr = await response.text().catch(() => "");
        lastError = sanitizeErrorText(rawErr, response.status);
      } catch (err: any) {
        if (isLastAttempt) throw err;
        lastError = err?.name === "AbortError" ? `timed out after ${timeoutMs}ms` : describeFetchError(err);
      } finally {
        clearTimeout(timeout);
      }

      const delay = computeBackoffDelay(attempt, this.retryBaseDelayMs);
      spec.onRetry?.(
        `[runner:warn] ${spec.method} ${spec.path} attempt ${attempt + 1}/${maxAttempts} failed (${lastError}); retrying in ${delay}ms`
      );
      await sleep(delay);
    }

    // Unreachable: the final attempt always returns or throws.
    throw new RunnerDriverError(`Runner request failed: ${lastError || "no response"}`, "DISPATCH_FAILED", "webhook");
  }

  public serializePayload(params: BuildDispatchParams): Record<string, any> {
    const jobId = params.buildId || params.deploymentId;
    return {
      jobId,
      deploymentId: params.deploymentId,
      buildId: params.buildId,
      serviceId: params.serviceId,
      serviceName: params.serviceName,
      repoUrl: params.repoUrl,
      branch: params.branch,
      commitSha: params.commitSha,
      commitMessage: params.commitMessage,
      rootDir: params.rootDir,
      buildCommand: params.buildCommand,
      startCommand: params.startCommand,
      dockerfile: params.dockerfile,
      prebuiltImage: params.prebuiltImage,
      prebuiltTarball: params.prebuiltTarball,
      replicas: params.replicas,
      port: params.port,
      healthCheckPath: params.healthCheckPath,
      cleanBuild: params.cleanBuild,
      environmentVariables: params.environmentVariables,
      databaseIds: params.databaseIds,
      volumes: params.volumes,
      subdomain: params.subdomain,
      callbackUrl: params.callbackUrl,
      instanceType: params.instanceType,
      tierEnforcement: params.tierEnforcement ?? "off",
      tierGrandfathered: params.tierGrandfathered !== false,
    };
  }

  public async dispatchBuild(params: BuildDispatchParams): Promise<BuildDispatchResult> {
    const payload = this.serializePayload(params);
    const bodyStr = JSON.stringify(payload);

    try {
      emitLog(params, `[runner] Dispatching build ${payload.jobId} to remote runner ${this.runnerUrl}`);
      const response = await this.signedRequest({
        method: "POST",
        path: "/api/builds",
        body: bodyStr,
        onRetry: (msg) => emitLog(params, msg),
      });

      if (!response.ok) {
        if (response.status === 401 || response.status === 403) {
          throw new AuthenticationError(`Runner rejected HMAC authentication (HTTP ${response.status})`);
        }
        const rawErr = await response.text().catch(() => "");
        const errText = sanitizeErrorText(rawErr, response.status);
        throw new RunnerDriverError(
          `Runner dispatch failed (HTTP ${response.status}): ${errText}`,
          "DISPATCH_FAILED",
          "webhook"
        );
      }

      const data = await response.json().catch(() => ({}));
      const jobId = data.jobId || payload.jobId;
      const status = mapWebhookStatus(data.status || "BUILDING");

      return {
        jobId,
        driverType: "webhook",
        status,
        streamUrl: data.streamUrl || `${this.runnerUrl}/api/builds/${jobId}/logs`,
        containerId: data.containerId,
        assignedPort: data.assignedPort || data.port,
        metadata: data.metadata || { runnerUrl: this.runnerUrl },
      };
    } catch (err: any) {
      if (err.name === "AbortError") {
        throw new TimeoutError(`Webhook dispatch timed out after ${this.timeoutMs}ms`);
      }
      if (err instanceof RunnerDriverError) {
        throw err;
      }
      throw new RunnerDriverError(`Webhook dispatch error: ${err.message}`, "DISPATCH_FAILED", "webhook");
    }
  }

  public async checkStatus(jobId: string, options?: { sinceLogCount?: number }): Promise<BuildStatusResult> {
    let response: Response;
    const pathname = `/api/builds/${encodeURIComponent(jobId)}`;
    const since = options?.sinceLogCount;
    try {
      response = await this.signedRequest({
        method: "GET",
        // Only new log lines: re-sending the whole build log every poll is
        // load on exactly the saturated runner that is failing to answer.
        path: since && since > 0 ? `${pathname}?since=${Math.floor(since)}` : pathname,
        signPath: pathname,
        signBody: jobId,
        maxAttempts: STATUS_POLL_MAX_ATTEMPTS,
        timeoutMs: Math.min(this.timeoutMs, STATUS_POLL_TIMEOUT_MS),
      });
    } catch (err: any) {
      if (err?.name === "AbortError") {
        throw new TimeoutError(`Status check timed out after ${Math.min(this.timeoutMs, STATUS_POLL_TIMEOUT_MS)}ms`);
      }
      throw new RunnerDriverError(`Status check error: ${describeFetchError(err)}`, "STATUS_CHECK_FAILED", "webhook");
    }

    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        throw new AuthenticationError(`Runner rejected HMAC authentication (HTTP ${response.status})`);
      }
      const rawErr = await response.text().catch(() => "");
      throw new RunnerDriverError(
        `Failed to check build status (HTTP ${response.status}): ${sanitizeErrorText(rawErr, response.status)}`,
        "STATUS_CHECK_FAILED",
        "webhook"
      );
    }

    const data = await response.json();
    return {
      jobId,
      status: mapWebhookStatus(data.status),
      exitCode: typeof data.exitCode === "number" ? data.exitCode : undefined,
      containerId: data.containerId,
      port: data.assignedPort || data.port,
      url: data.url,
      startedAt: data.startedAt,
      completedAt: data.completedAt,
      errorMessage: data.errorMessage || data.error,
      logs: data.logs,
      metadata: { ...(data.metadata || {}), ...(data.lastProgressAt ? { lastProgressAt: data.lastProgressAt } : {}), ...(typeof data.totalLogs === "number" ? { totalLogs: data.totalLogs } : {}), ...(data.simulated !== undefined ? { simulated: Boolean(data.simulated) } : {}) },
    };
  }

  public async restartContainer(containerId: string): Promise<RestartContainerResult> {
    try {
      const response = await this.signedRequest({
        method: "POST",
        path: `/api/containers/${encodeURIComponent(containerId)}/restart`,
        body: JSON.stringify({ containerId }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        return {
          restarted: false,
          containerId,
          message: `Restart failed (HTTP ${response.status}): ${sanitizeErrorText(data.error || "", response.status)}`,
        };
      }
      return {
        restarted: data.restarted !== false,
        containerId: data.containerId || containerId,
        port: data.port,
        message: data.error || data.message,
      };
    } catch (err: any) {
      return { restarted: false, containerId, message: err?.message };
    }
  }

  public async stopContainer(
    containerId: string,
    options: Partial<StopContainerParams> = {}
  ): Promise<StopContainerResult> {
    const bodyStr = JSON.stringify({
      containerId,
      signal: options.signal || "SIGTERM",
      timeoutSeconds: options.timeoutSeconds || 10,
    });

    try {
      const response = await this.signedRequest({
        method: "POST",
        path: `/api/containers/${encodeURIComponent(containerId)}/stop`,
        body: bodyStr,
      });

      if (!response.ok) {
        const errText = await response.text().catch(() => "");
        return {
          containerId,
          stopped: false,
          message: `Stop container failed (HTTP ${response.status}): ${sanitizeErrorText(errText, response.status)}`,
        };
      }

      const data = await response.json().catch(() => ({}));
      return {
        containerId,
        stopped: data.stopped !== false,
        message: data.message || "Container stopped successfully",
      };
    } catch (err: any) {
      return {
        containerId,
        stopped: false,
        message: err.message,
      };
    }
  }
}

// ─── 1b. LOAD-BALANCED WEBHOOK DRIVER (multi-runner pool) ───────────────────

/**
 * Dispatches to the least-loaded healthy runner from RUNNER_URLS, failing
 * over to the next runner when a dispatch is refused/unreachable. Job and
 * container affinity is remembered per process; on a cold process,
 * status/stop/restart probe runners in ranked order until one owns the job
 * (a 404/not-found from one runner is not terminal). Tenant traffic itself
 * is affinity-routed by the edge via the deployment's recorded runnerUrl —
 * a container only exists on the host that built it.
 */
export class LoadBalancedWebhookDriver implements RunnerDriver {
  public readonly type: RunnerDriverType = "webhook";
  private readonly drivers: Map<string, WebhookRunnerDriver>;
  private readonly affinity = new Map<string, string>();
  private rankedCache: { at: number; value: any[] } | null = null;

  constructor(
    private readonly nodes: Array<{ id: string; url: string; weight: number }>,
    webhookSecret: string,
    options: { fetchFn?: typeof fetch; timeoutMs?: number } = {}
  ) {
    if (!nodes.length) throw new RunnerDriverError("LoadBalancedWebhookDriver needs at least one runner", "INVALID_CONFIG", "webhook");
    this.drivers = new Map(
      nodes.map((n) => [n.id, new WebhookRunnerDriver({ runnerUrl: n.url, webhookSecret, fetchFn: options.fetchFn, timeoutMs: options.timeoutMs })])
    );
  }

  private async ranked() {
    if (this.rankedCache && Date.now() - this.rankedCache.at < 5_000) return this.rankedCache.value;
    const value = await this.rankedUncached();
    this.rankedCache = { at: Date.now(), value };
    return value;
  }

  private async rankedUncached() {
    const { checkRunnerPoolHealth } = await import("./runner-config");
    const ranked = await checkRunnerPoolHealth().catch(() => []);
    // Nodes configured here but absent from env health (tests/options) rank last.
    const known = new Set(ranked.map((r) => r.node.id));
    const extra = this.nodes
      .filter((n) => !known.has(n.id))
      .map((node) => ({ node, health: { online: true, status: "online" as const }, score: 50, eligible: true, reason: undefined }));
    const mine = ranked.filter((r) => this.drivers.has(r.node.id));
    return [...mine, ...extra];
  }

  public async dispatchBuild(params: BuildDispatchParams): Promise<BuildDispatchResult> {
    const { dispatchQueue, recordRunnerFailure, recordRunnerSuccess } = await import("./runner-pool");
    return dispatchQueue.run(async () => {
      const ranked = await this.ranked();
      const eligible = ranked.filter((r) => r.eligible);
      const attempts = eligible.length ? eligible : ranked;
      let lastError: Error | null = null;
      for (const candidate of attempts) {
        const driver = this.drivers.get(candidate.node.id)!;
        try {
          const result = await driver.dispatchBuild(params);
          recordRunnerSuccess(candidate.node.id);
          this.affinity.set(result.jobId, candidate.node.id);
          if (result.containerId) this.affinity.set(result.containerId, candidate.node.id);
          return {
            ...result,
            metadata: { ...(result.metadata || {}), runnerId: candidate.node.id, runnerUrl: candidate.node.url, loadScore: candidate.score },
          };
        } catch (err: any) {
          lastError = err;
          recordRunnerFailure(candidate.node.id);
          // Auth/config errors are pool-wide (shared secret); failing over
          // would only repeat them on every host.
          if (err instanceof AuthenticationError) throw err;
          emitLog(params, `[runner:lb] dispatch to ${candidate.node.id} failed (${err?.message || err}); failing over`);
        }
      }
      throw lastError ?? new RunnerDriverError("No runner available for dispatch", "DISPATCH_FAILED", "webhook");
    }, params.priority ?? 0);
  }

  private async withAffinity<T>(key: string, fn: (driver: WebhookRunnerDriver, nodeId: string) => Promise<T>, isNotFound: (v: T) => boolean): Promise<T> {
    const ranked = await this.ranked();
    const preferred = this.affinity.get(key);
    const order = [...ranked].sort((a, b) => (a.node.id === preferred ? -1 : b.node.id === preferred ? 1 : 0));
    let lastError: Error | null = null;
    let lastValue: T | undefined;
    for (const candidate of order) {
      try {
        const value = await fn(this.drivers.get(candidate.node.id)!, candidate.node.id);
        if (!isNotFound(value)) {
          this.affinity.set(key, candidate.node.id);
          return value;
        }
        lastValue = value;
      } catch (err: any) {
        lastError = err;
        if (err instanceof AuthenticationError) throw err;
        if (!/not found|404/i.test(String(err?.message || err))) {
          // Transient failure on the affinity runner: keep trying peers,
          // but remember the error in case none owns the job.
          continue;
        }
      }
    }
    if (lastValue !== undefined) return lastValue;
    throw lastError ?? new RunnerDriverError(`No runner owns ${key}`, "STATUS_CHECK_FAILED", "webhook");
  }

  public async checkStatus(jobId: string, options?: { sinceLogCount?: number }): Promise<BuildStatusResult> {
    const result = await this.withAffinity(jobId, (d) => d.checkStatus(jobId, options), () => false);
    const nodeId = this.affinity.get(jobId);
    const node = this.nodes.find((n) => n.id === nodeId);
    if (result.containerId && nodeId) this.affinity.set(result.containerId, nodeId);
    return { ...result, metadata: { ...(result.metadata || {}), ...(node ? { runnerId: node.id, runnerUrl: node.url } : {}) } };
  }

  public async stopContainer(containerId: string, options: Partial<StopContainerParams> = {}): Promise<StopContainerResult> {
    return this.withAffinity(containerId, (d) => d.stopContainer(containerId, options), (v) => !v.stopped);
  }

  public async restartContainer(containerId: string): Promise<RestartContainerResult> {
    return this.withAffinity(containerId, (d) => d.restartContainer(containerId), (v) => !v.restarted);
  }
}

// ─── 2. QUEUE / DB POLLING RUNNER DRIVER ─────────────────────────────────────

export interface QueueRunnerDriverConfig {
  dbClient?: any;
  pollIntervalMs?: number;
}

/**
 * Pull-mode driver (`RUNNER_QUEUE_MODE=pull`). With a Prisma client that has the
 * `DeploymentJob` model, `dispatchBuild` queues the job in Postgres and a runner daemon claims
 * it over HMAC (`POST /api/v1/runner/jobs/claim`), reporting progress to
 * `/api/v1/runner/jobs/:id/events`. Stop/restart become control jobs routed to the runner
 * that hosts the container. Without such a client it keeps an in-memory queue (tests/harness).
 */
export class QueueRunnerDriver implements RunnerDriver {
  public readonly type: RunnerDriverType = "queue";
  private readonly dbClient: any;
  private readonly inMemoryQueue: Map<string, { params: BuildDispatchParams; status: RunnerBuildStatus; updatedAt: Date }>;

  constructor(config: QueueRunnerDriverConfig = {}) {
    this.dbClient = config.dbClient || null;
    this.inMemoryQueue = new Map();
  }

  private get durable(): boolean {
    try {
      return typeof this.dbClient?.deploymentJob?.upsert === "function";
    } catch {
      return false;
    }
  }

  public async dispatchBuild(params: BuildDispatchParams): Promise<BuildDispatchResult> {
    if (this.durable) {
      const { enqueuePullJob } = await import("./job-queue");
      let jobId: string | null;
      try {
        jobId = await enqueuePullJob(params, this.dbClient);
      } catch (err: any) {
        throw new RunnerDriverError(`Queue dispatch DB error: ${err.message}`, "DB_ERROR", "queue");
      }
      if (!jobId) throw new RunnerDriverError("Queue dispatch failed: job not created", "DB_ERROR", "queue");
      emitLog(params, `[runner] Build queued as job ${jobId}; waiting for a pull-mode runner to claim it`);
      return {
        jobId,
        driverType: "queue",
        status: "QUEUED",
        metadata: { enqueuedAt: new Date().toISOString(), deploymentId: params.deploymentId, serviceId: params.serviceId },
      };
    }

    const jobId = params.buildId || params.deploymentId;
    this.inMemoryQueue.set(jobId, { params, status: "QUEUED", updatedAt: new Date() });
    return {
      jobId,
      driverType: "queue",
      status: "QUEUED",
      metadata: {
        enqueuedAt: new Date().toISOString(),
        deploymentId: params.deploymentId,
        serviceId: params.serviceId,
      },
    };
  }

  public async checkStatus(jobId: string): Promise<BuildStatusResult> {
    if (this.durable) {
      const { getQueueJobStatus } = await import("./job-queue");
      let res: BuildStatusResult | null;
      try {
        res = await getQueueJobStatus(jobId, this.dbClient);
      } catch (err: any) {
        throw new RunnerDriverError(`Queue checkStatus DB error: ${err.message}`, "DB_ERROR", "queue");
      }
      return res || { jobId, status: "FAILED", errorMessage: `Job ${jobId} not found in build queue` };
    }

    const entry = this.inMemoryQueue.get(jobId);
    if (!entry) {
      return {
        jobId,
        status: "FAILED",
        errorMessage: `Job ${jobId} not found in build queue`,
      };
    }
    return { jobId, status: entry.status, startedAt: entry.updatedAt };
  }

  public updateJobStatus(jobId: string, status: RunnerBuildStatus): void {
    const entry = this.inMemoryQueue.get(jobId);
    if (entry) {
      entry.status = status;
      entry.updatedAt = new Date();
    }
  }

  public async stopContainer(
    containerId: string,
    _options: Partial<StopContainerParams> = {}
  ): Promise<StopContainerResult> {
    if (this.durable) {
      const { enqueueControlJob, findRunnerForContainer } = await import("./job-queue");
      const targetRunnerId = await findRunnerForContainer(containerId, this.dbClient);
      const id = await enqueueControlJob("stop", containerId, { targetRunnerId }, this.dbClient);
      return {
        containerId,
        stopped: false,
        queued: Boolean(id),
        message: id ? `Stop queued as job ${id} for runner ${targetRunnerId || "(any)"}` : "Failed to queue stop job",
      };
    }

    for (const [id, item] of this.inMemoryQueue.entries()) {
      if (id === containerId || item.params.deploymentId === containerId) {
        item.status = "CANCELLED";
      }
    }
    return {
      containerId,
      stopped: true,
      message: `Job ${containerId} cancelled in queue`,
    };
  }

  public async restartContainer(containerId: string): Promise<RestartContainerResult> {
    if (!this.durable) return { restarted: false, containerId, message: "Queue driver has no durable store" };
    const { enqueueControlJob, findRunnerForContainer } = await import("./job-queue");
    const targetRunnerId = await findRunnerForContainer(containerId, this.dbClient);
    const id = await enqueueControlJob("restart", containerId, { targetRunnerId }, this.dbClient);
    return {
      restarted: false,
      queued: Boolean(id),
      containerId,
      message: id ? `Restart queued as job ${id}` : "Failed to queue restart job",
    };
  }
}

// ─── 3. SSH REMOTE RUNNER DRIVER ─────────────────────────────────────────────

export interface SshExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export interface SshClient {
  execute(command: string): Promise<SshExecResult>;
  close?(): Promise<void> | void;
}

/**
 * System CLI SSH Client executing commands via system ssh binary.
 */
export class CliSshClient implements SshClient {
  private readonly host: string;
  private readonly port: number;
  private readonly username: string;
  private readonly privateKeyPath?: string;

  constructor(options: { host: string; port?: number; username: string; privateKeyPath?: string }) {
    this.host = options.host;
    this.port = options.port || 22;
    this.username = options.username;
    this.privateKeyPath = options.privateKeyPath;
  }

  /**
   * Escapes shell metacharacters (quotes, $, `, ;, &, |, \) so command arguments
   * cannot trigger unintended shell expansion or arbitrary execution.
   */
  private escapeShellCommand(cmd: string): string {
    return cmd
      .replace(/\\/g, "\\\\")
      .replace(/"/g, '\\"')
      .replace(/\$/g, "\\$")
      .replace(/`/g, "\\`")
      .replace(/;/g, "\\;")
      .replace(/&/g, "\\&")
      .replace(/\|/g, "\\|")
      .replace(/</g, "\\<")
      .replace(/>/g, "\\>")
      .replace(/\n/g, "\\n")
      .replace(/\r/g, "\\r");
  }

  public async execute(command: string): Promise<SshExecResult> {
    const keyFlag = this.privateKeyPath ? `-i "${this.privateKeyPath.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\$/g, "\\$").replace(/`/g, "\\`")}"` : "";
    const safeHost = this.host.replace(/[^a-zA-Z0-9._-]/g, "");
    const safeUser = this.username.replace(/[^a-zA-Z0-9._-]/g, "");
    const safePort = Number.isInteger(this.port) && this.port > 0 && this.port <= 65535 ? this.port : 22;
    const escapedCmd = this.escapeShellCommand(command);
    const sshCmd = `ssh -o StrictHostKeyChecking=no -o ConnectTimeout=10 -p ${safePort} ${keyFlag} ${safeUser}@${safeHost} "${escapedCmd}"`;

    try {
      const { stdout, stderr } = await execAsync(sshCmd);
      return { stdout: stdout.trim(), stderr: stderr.trim(), exitCode: 0 };
    } catch (err: any) {
      return {
        stdout: (err.stdout || "").trim(),
        stderr: (err.stderr || err.message || "").trim(),
        exitCode: typeof err.code === "number" ? err.code : 1,
      };
    }
  }
}

/**
 * Deterministic in-memory Mock SSH Client for testing and simulation.
 */
export class MockSshClient implements SshClient {
  public history: Array<{ command: string; timestamp: number }> = [];
  private handlers: Array<{ pattern: RegExp; handler: (cmd: string) => SshExecResult }> = [];
  public containers: Map<string, { status: string; exitCode: number; port: number }> = new Map();

  constructor() {
    this.initDefaultHandlers();
  }

  private initDefaultHandlers(): void {
    // Node provisioning & health checks
    this.addHandler(/which docker/, () => ({ stdout: "/usr/bin/docker\n", stderr: "", exitCode: 0 }));
    this.addHandler(/which nixpacks/, () => ({ stdout: "/usr/local/bin/nixpacks\n", stderr: "", exitCode: 0 }));
    this.addHandler(/which git/, () => ({ stdout: "/usr/bin/git\n", stderr: "", exitCode: 0 }));
    this.addHandler(/docker info/, () => ({
      stdout: "Server Version: 24.0.7\nOperating System: Ubuntu 22.04 LTS\nContainers: 2\n",
      stderr: "",
      exitCode: 0,
    }));
    this.addHandler(/free -m/, () => ({
      stdout: "              total        used        free      shared  buff/cache   available\nMem:          16000        3500       12500           0           0       12500\n",
      stderr: "",
      exitCode: 0,
    }));
    this.addHandler(/uptime/, () => ({
      stdout: " 09:30:00 up 12 days, 4:15,  1 user,  load average: 0.15, 0.10, 0.05\n",
      stderr: "",
      exitCode: 0,
    }));

    // Docker run
    this.addHandler(/docker run/, (cmd) => {
      const containerId = "c_" + crypto.randomBytes(6).toString("hex");
      let assignedPort = 3000;
      const portMatch = cmd.match(/-p\s+(\d+):/);
      if (portMatch) {
        assignedPort = parseInt(portMatch[1], 10);
      }
      this.containers.set(containerId, { status: "running", exitCode: 0, port: assignedPort });
      return { stdout: containerId, stderr: "", exitCode: 0 };
    });

    // Docker inspect
    this.addHandler(/docker inspect\s+([^\s]+)/, (cmd) => {
      const match = cmd.match(/docker inspect\s+([^\s]+)/);
      const containerId = match ? match[1] : "";
      const container = this.containers.get(containerId) || { status: "running", exitCode: 0, port: 3000 };

      const inspectJson = [
        {
          Id: containerId,
          State: {
            Status: container.status,
            Running: container.status === "running",
            ExitCode: container.exitCode,
            StartedAt: new Date().toISOString(),
          },
          NetworkSettings: {
            Ports: {
              "3000/tcp": [{ HostIp: "0.0.0.0", HostPort: String(container.port) }],
            },
          },
        },
      ];
      return { stdout: JSON.stringify(inspectJson), stderr: "", exitCode: 0 };
    });

    // Docker stop
    this.addHandler(/docker stop/, (cmd) => {
      const match = cmd.match(/docker stop(?:\s+-t\s+\d+)?\s+([^\s]+)/);
      const containerId = match ? match[1] : "";
      const container = this.containers.get(containerId);
      if (container) {
        container.status = "exited";
        container.exitCode = 0;
      }
      return { stdout: containerId, stderr: "", exitCode: 0 };
    });

    // Docker rm
    this.addHandler(/docker rm/, () => ({ stdout: "ok", stderr: "", exitCode: 0 }));
  }

  public addHandler(pattern: RegExp, handler: (cmd: string) => SshExecResult): void {
    this.handlers.unshift({ pattern, handler });
  }

  public async execute(command: string): Promise<SshExecResult> {
    this.history.push({ command, timestamp: Date.now() });

    for (const h of this.handlers) {
      if (h.pattern.test(command)) {
        return h.handler(command);
      }
    }

    return { stdout: "", stderr: `Unknown command: ${command}`, exitCode: 1 };
  }
}

export interface SshRunnerDriverConfig {
  host: string;
  port?: number;
  username: string;
  privateKey?: string;
  privateKeyPath?: string;
  sshClient?: SshClient;
  workDir?: string;
  /** Shared HMAC secret exported as RUNNER_SECRET to the remote command environment. */
  runnerSecret?: string;
  /** Total attempts for an SSH command that fails to connect (exit 255). Default 4. */
  maxAttempts?: number;
  retryBaseDelayMs?: number;
}

/** ssh(1) exits with 255 when the connection itself failed (as opposed to the remote command). */
const SSH_CONNECTION_FAILURE_EXIT = 255;

export class SshRunnerDriver implements RunnerDriver {
  public readonly type: RunnerDriverType = "ssh";
  public readonly host: string;
  public readonly port: number;
  public readonly username: string;
  public readonly sshClient: SshClient;
  public readonly workDir: string;
  private readonly runnerSecret?: string;
  private readonly maxAttempts: number;
  private readonly retryBaseDelayMs: number;

  constructor(config: SshRunnerDriverConfig) {
    if (!config?.host) {
      throw new RunnerDriverError("host is required for SshRunnerDriver", "INVALID_CONFIG", "ssh");
    }
    if (!config?.username) {
      throw new RunnerDriverError("username is required for SshRunnerDriver", "INVALID_CONFIG", "ssh");
    }

    this.host = config.host;
    this.port = config.port || 22;
    this.username = config.username;
    this.workDir = config.workDir || "/var/syncbay";
    this.runnerSecret = config.runnerSecret;
    this.maxAttempts = Math.max(1, config.maxAttempts ?? RETRY_MAX_ATTEMPTS);
    this.retryBaseDelayMs = config.retryBaseDelayMs ?? RETRY_BASE_DELAY_MS;
    this.sshClient =
      config.sshClient ||
      new CliSshClient({
        host: this.host,
        port: this.port,
        username: this.username,
        privateKeyPath: config.privateKeyPath,
      });
  }

  /**
   * Runs a remote command, retrying with exponential backoff + jitter while the SSH
   * connection itself fails (exit 255). Remote command failures are returned as-is.
   */
  private async executeWithRetry(command: string, onRetry?: (msg: string) => void): Promise<SshExecResult> {
    let result: SshExecResult = { stdout: "", stderr: "", exitCode: SSH_CONNECTION_FAILURE_EXIT };
    for (let attempt = 0; attempt < this.maxAttempts; attempt += 1) {
      result = await this.sshClient.execute(command);
      if (result.exitCode !== SSH_CONNECTION_FAILURE_EXIT || attempt === this.maxAttempts - 1) {
        return result;
      }
      const delay = computeBackoffDelay(attempt, this.retryBaseDelayMs);
      onRetry?.(
        `[runner:warn] SSH connection to ${this.host} failed (attempt ${attempt + 1}/${this.maxAttempts}): ${result.stderr || "exit 255"}; retrying in ${delay}ms`
      );
      await sleep(delay);
    }
    return result;
  }

  /** Prefixes the remote command with the runner HMAC env so remote tooling can sign callbacks. */
  private withRunnerEnv(command: string): string {
    if (!this.runnerSecret) return command;
    return `RUNNER_SECRET='${this.runnerSecret.replace(/'/g, "'\\''")}' ${command}`;
  }

  /**
   * Remote server provisioning: verifies presence of Docker, Nixpacks, and Git.
   */
  public async provisionNode(): Promise<{
    success: boolean;
    installed: { docker: boolean; nixpacks: boolean; git: boolean };
    message?: string;
  }> {
    const checkDocker = await this.sshClient.execute("which docker");
    const checkNixpacks = await this.sshClient.execute("which nixpacks");
    const checkGit = await this.sshClient.execute("which git");

    const installed = {
      docker: checkDocker.exitCode === 0,
      nixpacks: checkNixpacks.exitCode === 0,
      git: checkGit.exitCode === 0,
    };

    const success = installed.docker && installed.git;
    return {
      success,
      installed,
      message: success
        ? "Node provisioned and ready for runner execution"
        : "Node missing required binaries (Docker and Git required)",
    };
  }

  /**
   * Health check on remote Linux node: verifies Docker daemon, memory, and load.
   */
  public async checkNodeHealth(): Promise<{
    healthy: boolean;
    dockerRunning: boolean;
    memoryFreeMb?: number;
    uptime?: string;
  }> {
    const dockerInfo = await this.sshClient.execute("docker info");
    const freeMem = await this.sshClient.execute("free -m");
    const uptime = await this.sshClient.execute("uptime");

    const dockerRunning = dockerInfo.exitCode === 0;

    let memoryFreeMb: number | undefined;
    const memMatch = freeMem.stdout.match(/Mem:\s+\d+\s+\d+\s+(\d+)/);
    if (memMatch) {
      memoryFreeMb = parseInt(memMatch[1], 10);
    }

    return {
      healthy: dockerRunning,
      dockerRunning,
      memoryFreeMb,
      uptime: uptime.stdout.trim(),
    };
  }

  public serializeCommand(params: BuildDispatchParams): string {
    const rawServiceName = params.serviceName || "service";
    const sanitizedServiceName = rawServiceName.replace(/[^a-zA-Z0-9_-]/g, "").toLowerCase() || "service";
    const commitSha = params.commitSha ? params.commitSha.replace(/[^a-zA-Z0-9]/g, "").slice(0, 7) : "latest";
    const tag = `syncbay-${sanitizedServiceName}:${commitSha || "latest"}`;
    const buildOrDepId = (params.buildId || params.deploymentId || "build").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 8);
    const name = `syncbay-${sanitizedServiceName}-${buildOrDepId}`;

    const containerPort = params.containerPort || params.port || 3000;
    const hostPort = params.hostPort || params.port || 3000;
    const safeHostPort = Number.isInteger(hostPort) && hostPort > 0 && hostPort <= 65535 ? hostPort : 3000;
    const safeContainerPort = Number.isInteger(containerPort) && containerPort > 0 && containerPort <= 65535 ? containerPort : 3000;

    const envFlags: string[] = [];
    if (params.environmentVariables) {
      for (const [k, v] of Object.entries(params.environmentVariables)) {
        const safeKey = k.replace(/[^a-zA-Z0-9_]/g, "");
        if (!safeKey) continue;
        envFlags.push(`-e ${safeKey}='${String(v).replace(/'/g, "'\\''")}'`);
      }
    }

    // Hardening mirrors runner/src/container-hardening.ts defaults: caps,
    // no capabilities, no privilege escalation, loopback-only publish.
    // Tier caps replace the uniform caps only under enforce for
    // non-grandfathered services; off/log/grandfathered stay 1g/1.
    const caps = resolveTierCaps({
      instanceType: params.instanceType,
      mode: params.tierEnforcement ?? "off",
      grandfathered: params.tierGrandfathered !== false,
    });
    const memory = caps.applied ? `${caps.memoryMb}m` : "1g";
    const cpus = caps.applied ? String(caps.cpus) : "1";
    return `docker run -d --name ${name} --restart unless-stopped --memory=${memory} --memory-swap=${memory} --cpus=${cpus} --pids-limit=512 --cap-drop=ALL --security-opt=no-new-privileges:true -p 127.0.0.1:${safeHostPort}:${safeContainerPort} ${dockerVolumeArgs(params.volumes)} ${envFlags.join(" ")} ${tag}`.replace(/ {2,}/g, " ").trim();
  }

  public async dispatchBuild(params: BuildDispatchParams): Promise<BuildDispatchResult> {
    const jobId = params.buildId || params.deploymentId;
    const runCmd = this.serializeCommand(params);

    emitLog(params, `[runner] Dispatching container ${jobId} to ${this.username}@${this.host} over SSH`);
    const execResult = await this.executeWithRetry(this.withRunnerEnv(runCmd), (msg) => emitLog(params, msg));
    if (execResult.exitCode !== 0) {
      throw new RunnerDriverError(
        `SSH remote container dispatch failed: ${execResult.stderr || execResult.stdout}`,
        "DISPATCH_FAILED",
        "ssh"
      );
    }

    const containerId = execResult.stdout.trim().split("\n").pop() || jobId;
    const assignedPort = params.hostPort || params.port || 3000;

    return {
      jobId,
      driverType: "ssh",
      status: "ACTIVE",
      containerId,
      assignedPort,
      metadata: {
        host: this.host,
        executedCommand: runCmd,
      },
    };
  }

  public async checkStatus(jobId: string): Promise<BuildStatusResult> {
    const sanitizedJobId = jobId.replace(/[^a-zA-Z0-9_.-]/g, "");
    if (!sanitizedJobId) {
      return {
        jobId,
        status: "FAILED",
        errorMessage: "Invalid job identifier provided",
      };
    }
    const inspectResult = await this.executeWithRetry(`docker inspect ${sanitizedJobId}`);

    if (inspectResult.exitCode !== 0) {
      return {
        jobId,
        status: "FAILED",
        errorMessage: `Failed to inspect container: ${inspectResult.stderr}`,
      };
    }

    try {
      const parsed = JSON.parse(inspectResult.stdout);
      const container = Array.isArray(parsed) ? parsed[0] : parsed;
      const state = container?.State || {};
      const status = mapDockerStatus(state);

      let port: number | undefined;
      const portBindings = container?.NetworkSettings?.Ports;
      if (portBindings) {
        for (const key of Object.keys(portBindings)) {
          const binding = portBindings[key]?.[0];
          if (binding?.HostPort) {
            port = parseInt(binding.HostPort, 10);
            break;
          }
        }
      }

      return {
        jobId,
        status,
        exitCode: state.ExitCode,
        containerId: container?.Id || jobId,
        port,
        startedAt: state.StartedAt,
        completedAt: state.FinishedAt,
      };
    } catch (err: any) {
      throw new RunnerDriverError(`Failed to parse docker inspect output: ${err.message}`, "PARSE_ERROR", "ssh");
    }
  }

  public async stopContainer(
    containerId: string,
    options: Partial<StopContainerParams> = {}
  ): Promise<StopContainerResult> {
    const sanitizedContainerId = containerId.replace(/[^a-zA-Z0-9_.-]/g, "");
    if (!sanitizedContainerId) {
      return {
        containerId,
        stopped: false,
        message: "Invalid container identifier provided",
      };
    }
    const timeout = typeof options.timeoutSeconds === "number" && options.timeoutSeconds >= 0 ? options.timeoutSeconds : 10;
    const stopCmd = `docker stop -t ${timeout} ${sanitizedContainerId}`;
    const rmCmd = `docker rm -f ${sanitizedContainerId}`;

    const stopRes = await this.executeWithRetry(stopCmd);
    await this.executeWithRetry(rmCmd).catch(() => null);

    const stopped = stopRes.exitCode === 0;
    return {
      containerId,
      stopped,
      message: stopped
        ? "Container stopped and removed successfully via SSH"
        : `Failed to stop container: ${stopRes.stderr}`,
    };
  }
  public async restartContainer(containerId: string): Promise<RestartContainerResult> {
    const safeId = containerId.replace(/[^a-zA-Z0-9_.-]/g, "");
    if (!safeId) return { restarted: false, containerId, message: "Invalid container identifier provided" };
    const res = await this.executeWithRetry(`docker restart -t 10 ${safeId}`);
    if (res.exitCode !== 0) return { restarted: false, containerId, message: `docker restart failed: ${res.stderr}` };
    const status = await this.checkStatus(safeId).catch(() => null);
    return { restarted: true, containerId, port: status?.port, message: "Container restarted via SSH" };
  }
}

// ─── 4. LOCAL SIMULATED RUNNER DRIVER ────────────────────────────────────────

export class LocalRunnerDriver implements RunnerDriver {
  public readonly type: RunnerDriverType = "local";
  private containers: Map<string, { status: RunnerBuildStatus; port: number; containerId?: string; errorMessage?: string }> = new Map();
  private pipeline?: any;

  constructor(config?: { pipeline?: any }) {
    this.pipeline = config?.pipeline;
  }

  private async getPipeline(): Promise<any> {
    if (this.pipeline === undefined) {
      // One pipeline per process (and executor kind): it owns the spawned processes, so a later
      // driver instance (supersede, pause, restart) can stop or restart what an earlier one started.
      const key = `${(process.env.RUNNER_DRIVER || "").toLowerCase() === "mock" ? "mock" : "default"}:${process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.VERCEL ? "serverless" : "host"}`;
      const shared = ((globalThis as any).__syncbay_local_pipelines ??= new Map<string, any>());
      if (shared.has(key)) {
        this.pipeline = shared.get(key);
        return this.pipeline;
      }
      try {
        const pipelineModule = await import("../../../runner/src/pipeline");
        this.pipeline = new pipelineModule.BuildPipeline();
        shared.set(key, this.pipeline);
      } catch (err1: any) {
        try {
          const path = await import("node:path");
          const pipelinePath = path.resolve(process.cwd(), "runner/src/pipeline");
          const pipelineModule = await import(/* webpackIgnore: true */ pipelinePath);
          this.pipeline = new pipelineModule.BuildPipeline();
        } catch (err2: any) {
          console.warn("[LocalRunnerDriver] Warning: Could not import runner/src/pipeline:", err1.message);
        }
      }
    }
    return this.pipeline;
  }

  public async dispatchBuild(params: BuildDispatchParams): Promise<BuildDispatchResult> {
    const jobId = params.buildId || params.deploymentId;
    const defaultAssignedPort = params.targetPort || params.port || 3000;
    const defaultContainerId = "c_local_" + jobId.slice(0, 8);

    const pipeline = await this.getPipeline();
    if (pipeline) {
      emitLog(params, `[local-runner] Dispatching build ${jobId} to local execution pipeline...`);
      const result = await pipeline.execute({
        jobId,
        deploymentId: params.deploymentId,
        serviceId: params.serviceId,
        serviceName: params.serviceName,
        repoUrl: params.repoUrl,
        branch: params.branch,
        commitSha: params.commitSha,
        rootDir: params.rootDir,
        buildCommand: params.buildCommand,
        startCommand: params.startCommand,
        dockerfile: params.dockerfile,
        prebuiltImage: params.prebuiltImage,
        prebuiltTarball: params.prebuiltTarball,
        replicas: params.replicas,
        targetPort: params.targetPort || params.port || 3000,
        healthCheckPath: params.healthCheckPath,
        instanceType: params.instanceType,
        tierEnforcement: params.tierEnforcement ?? "off",
        tierGrandfathered: params.tierGrandfathered !== false,
        cleanBuild: params.cleanBuild,
        environmentVariables: params.environmentVariables,
        databaseIds: params.databaseIds,
        volumes: params.volumes,
        onLog: (line: string) => emitLog(params, line),
      });

      if (!result.success) {
        this.containers.set(jobId, { status: "FAILED", port: defaultAssignedPort, containerId: defaultContainerId, errorMessage: result.error });
        throw new RunnerDriverError(result.error || "Build pipeline execution failed", "PIPELINE_FAILED", "local");
      }

      const assignedPort = result.assignedPort || defaultAssignedPort;
      const containerId = result.containerId || defaultContainerId;

      this.containers.set(jobId, { status: "ACTIVE", port: assignedPort, containerId });
      this.containers.set(containerId, { status: "ACTIVE", port: assignedPort, containerId });

      return {
        jobId,
        driverType: "local",
        status: "ACTIVE",
        containerId,
        assignedPort,
        streamUrl: `/api/deployments/${params.deploymentId}/logs/stream`,
        metadata: {
          strategy: result.strategy,
          imageTag: result.imageTag,
          simulated: Boolean(result.simulated),
          ...(result.replicaPorts?.length ? { replicaPorts: result.replicaPorts } : {}),
        },
      };
    }

    // If a real repo or build/start commands were specified, we must not falsely pretend the build succeeded
    if (params.repoUrl || params.buildCommand || params.startCommand) {
      if (process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.VERCEL) {
        emitLog(params, `[local-runner] Serverless environment detected. Simulating deployment for ${jobId}...`);
        emitLog(params, `[pipeline] Scanning repository files for runtime signatures...`);
        emitLog(params, `[pipeline] Build completed successfully`);
        this.containers.set(jobId, { status: "ACTIVE", port: defaultAssignedPort, containerId: defaultContainerId });
        this.containers.set(defaultContainerId, { status: "ACTIVE", port: defaultAssignedPort, containerId: defaultContainerId });
        return {
          jobId,
          driverType: "local",
          status: "ACTIVE",
          containerId: defaultContainerId,
          assignedPort: defaultAssignedPort,
          streamUrl: `/api/deployments/${params.deploymentId}/logs/stream`,
          metadata: { strategy: "nixpacks", simulated: true },
        };
      }
      throw new RunnerDriverError(
        "Local runner execution pipeline is not available on this host to build repository",
        "PIPELINE_UNAVAILABLE",
        "local"
      );
    }

    // Fast-path / simulation for empty harness services without commands or repositories
    this.containers.set(jobId, { status: "ACTIVE", port: defaultAssignedPort, containerId: defaultContainerId });
    this.containers.set(defaultContainerId, { status: "ACTIVE", port: defaultAssignedPort, containerId: defaultContainerId });

    return {
      jobId,
      driverType: "local",
      status: "ACTIVE",
      containerId: defaultContainerId,
      assignedPort: defaultAssignedPort,
      streamUrl: `/api/deployments/${params.deploymentId}/logs/stream`,
    };
  }

  public async checkStatus(jobId: string): Promise<BuildStatusResult> {
    const item = this.containers.get(jobId);
    if (!item) {
      return {
        jobId,
        status: "FAILED",
        errorMessage: "Local container not found",
      };
    }

    return {
      jobId,
      status: item.status,
      port: item.port,
      containerId: item.containerId,
      errorMessage: item.errorMessage,
    };
  }

  public async stopContainer(
    containerId: string,
    _options: Partial<StopContainerParams> = {}
  ): Promise<StopContainerResult> {
    const item = this.containers.get(containerId);
    if (item) {
      item.status = "CANCELLED";
    }

    let releasedPort = item?.port;
    const pipeline = await this.getPipeline();
    if (pipeline && typeof pipeline.stopContainer === "function") {
      const pRes = await pipeline.stopContainer(containerId).catch(() => null);
      if (pRes?.releasedPort !== undefined) {
        releasedPort = pRes.releasedPort;
      }
    }

    return {
      containerId,
      stopped: true,
      releasedPort,
      message: "Local container stopped",
    };
  }
  public async restartContainer(containerId: string): Promise<RestartContainerResult> {
    const pipeline = await this.getPipeline();
    if (!pipeline || typeof pipeline.restartContainer !== "function") {
      return { restarted: false, containerId, message: "Local pipeline cannot restart instances" };
    }
    const res = await pipeline.restartContainer(containerId).catch((err: any) => ({ restarted: false, error: err?.message }));
    if (res.restarted && res.containerId) {
      const port = res.port ?? this.containers.get(containerId)?.port ?? 0;
      this.containers.set(res.containerId, { status: "ACTIVE", port, containerId: res.containerId });
    }
    return { restarted: Boolean(res.restarted), containerId: res.containerId || containerId, port: res.port, message: res.error };
  }
}

// ─── 5. RUNNER DRIVER FACTORY ────────────────────────────────────────────────

type DriverFactoryFn = (config?: any) => RunnerDriver;

export class RunnerDriverFactory {
  private static registry: Map<RunnerDriverType, DriverFactoryFn> = new Map<RunnerDriverType, DriverFactoryFn>([
    ["webhook", (config) => new WebhookRunnerDriver(config)],
    ["queue", (config) => new QueueRunnerDriver(config)],
    ["ssh", (config) => new SshRunnerDriver(config)],
    ["local", (config) => new LocalRunnerDriver(config)],
  ]);

  public static registerDriver(type: RunnerDriverType, factory: DriverFactoryFn): void {
    RunnerDriverFactory.registry.set(type, factory);
  }

  public static createDriver(type: RunnerDriverType, config?: any): RunnerDriver {
    const factory = RunnerDriverFactory.registry.get(type);
    if (!factory) {
      throw new RunnerDriverError(
        `Unsupported runner driver type: "${type}". Supported types: ${Array.from(RunnerDriverFactory.registry.keys()).join(", ")}`,
        "UNSUPPORTED_DRIVER"
      );
    }
    return factory(config);
  }

  public static getAvailableDrivers(): RunnerDriverType[] {
    return Array.from(RunnerDriverFactory.registry.keys());
  }
}

/**
 * Resolves appropriate runner driver instance based on deployment options and environment.
 *
 * Precedence: explicit `driverType` → `RUNNER_DRIVER` env (webhook | ssh | queue | local | mock;
 * aliases such as `ec2`/`cloud` mean webhook, `pull` means queue — see `normalizeRunnerDriver`)
 * → `RUNNER_URL` (webhook) → `RUNNER_QUEUE_MODE=pull` (queue) → local. An unrecognised driver
 * name throws `RunnerConfigError` instead of silently selecting the local/simulated driver.
 * `mock` is the local driver whose pipeline uses MockPipelineExecutor (the runner reads
 * `RUNNER_DRIVER=mock` itself).
 * Webhook/SSH drivers require a runner secret; in production a missing one throws AuthenticationError,
 * and a webhook driver without RUNNER_URL throws RunnerConfigError. Both carry the actionable
 * message from `runner-config.ts` (what is missing, where, and how to fix it).
 */
export function getRunnerDriver(
  driverType?: "LOCAL" | "CLOUD" | "webhook" | "queue" | "ssh" | "local" | "mock",
  options?: any
): RunnerDriver {
  const { driver: normalized, raw, unknown } = normalizeRunnerDriver(driverType || process.env.RUNNER_DRIVER);
  if (unknown && raw) throw new RunnerConfigError(unknownDriverMessage(raw));
  if (normalized === "local" || normalized === "mock" || process.env.RUNNER_FORCE_LOCAL === "true") {
    // Defense in depth (preflight in runner-config.ts reports the same): simulated
    // drivers must never run on the production control plane, however selected.
    const serverless = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);
    if (
      process.env.NODE_ENV === "production" &&
      (normalized === "mock" || process.env.RUNNER_FORCE_LOCAL === "true" || (serverless && !process.env.RUNNER_URL))
    ) {
      throw new RunnerConfigError(
        "Runner not configured: simulated/local runner drivers (RUNNER_DRIVER=mock|local, RUNNER_FORCE_LOCAL) " +
          "are disabled in production. Configure a remote runner (RUNNER_DRIVER=webhook with RUNNER_URL and RUNNER_SECRET)."
      );
    }
    return RunnerDriverFactory.createDriver("local", options);
  }
  const queueMode = (process.env.RUNNER_QUEUE_MODE || "").trim().toLowerCase();
  const pullMode = queueMode === "pull" || queueMode === "true";
  if (normalized === "webhook" || ((process.env.RUNNER_URL || process.env.RUNNER_URLS || options?.runnerUrls) && !pullMode && !normalized)) {
    const webhookSecret = options?.webhookSecret || resolveRunnerSecret();
    if (!process.env.RUNNER_URL && !process.env.RUNNER_URLS && !options?.runnerUrl && !options?.runnerUrls && process.env.NODE_ENV === "production") {
      throw new RunnerConfigError(missingRunnerUrlMessage());
    }
    const pool = options?.runnerUrls
      ? parseRunnerPool({ RUNNER_URLS: Array.isArray(options.runnerUrls) ? options.runnerUrls.join(",") : String(options.runnerUrls) })
      : parseRunnerPool();
    if (pool.length > 1 && !options?.runnerUrl) {
      return new LoadBalancedWebhookDriver(pool, webhookSecret, options);
    }
    return RunnerDriverFactory.createDriver("webhook", {
      runnerUrl: options?.runnerUrl || pool[0]?.url || process.env.RUNNER_URL || "http://localhost:8080",
      webhookSecret,
      ...options,
    });
  }
  if (normalized === "queue" || (pullMode && normalized !== "ssh")) {
    const { db } = require("@/lib/db");
    return RunnerDriverFactory.createDriver("queue", { ...options, dbClient: db });
  }
  if (normalized === "ssh") {
    return RunnerDriverFactory.createDriver("ssh", {
      host: process.env.RUNNER_SSH_HOST || "127.0.0.1",
      port: process.env.RUNNER_SSH_PORT ? parseInt(process.env.RUNNER_SSH_PORT, 10) : 22,
      username: process.env.RUNNER_SSH_USER || "root",
      privateKeyPath: process.env.RUNNER_SSH_KEY_PATH,
      runnerSecret: options?.runnerSecret || resolveRunnerSecret(),
      ...options,
    });
  }
  if (
    process.env.NODE_ENV === "production" &&
    (process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME) &&
    !process.env.RUNNER_URL
  ) {
    throw new RunnerConfigError(
      "Runner not configured: no runner is set, so deployments would only be simulated. " +
        "Configure a remote runner (RUNNER_DRIVER=webhook with RUNNER_URL and RUNNER_SECRET)."
    );
  }
  return RunnerDriverFactory.createDriver("local", options);
}
