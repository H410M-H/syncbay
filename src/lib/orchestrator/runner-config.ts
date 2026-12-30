/**
 * Runner configuration status, deploy preflight and health (Team A, v1.2).
 *
 * `getRunnerConfigStatus()` mirrors `getRunnerDriver()`'s choice from the environment and says
 * which runner mode deploys will use and what, if anything, is missing. It never returns a
 * secret value: only whether one is set, and the host of the runner URL.
 * `assertRunnerConfigured()` is the deploy preflight. Routers call it before they create a
 * deployment row, so a misconfigured runner is a PRECONDITION_FAILED instead of a FAILED deployment.
 * `checkRunnerHealth()` probes the runner daemon's unauthenticated `GET /health`.
 *
 * This module reads only the environment (no imports), so `runner-driver.ts` can use its
 * messages without an import cycle.
 */

export type RunnerMode = "webhook" | "ssh" | "queue" | "local" | "simulated";

/** Canonical driver names accepted in `RUNNER_DRIVER` (aliases below map onto these). */
export type RunnerDriverName = "webhook" | "ssh" | "queue" | "local" | "mock";

/**
 * Deployment-target names operators put in `RUNNER_DRIVER` by mistake. `ec2` (the runner
 * host) is the webhook driver reached over `RUNNER_URL`; before this map existed it only
 * worked by accident while `RUNNER_URL` was set, and silently selected the in-process
 * (simulated, on serverless) driver when it was not.
 */
const RUNNER_DRIVER_ALIASES: Record<string, RunnerDriverName> = {
  ec2: "webhook",
  aws: "webhook",
  cloud: "webhook",
  remote: "webhook",
  push: "webhook",
  http: "webhook",
  https: "webhook",
  pull: "queue",
  "in-process": "local",
  inprocess: "local",
  simulated: "mock",
};

export interface NormalizedRunnerDriver {
  /** Canonical driver, or null when unset/unknown. */
  driver: RunnerDriverName | null;
  /** The raw value as configured (trimmed, lower-cased), or null when unset. */
  raw: string | null;
  /** True when `raw` was an alias for `driver` rather than the canonical name. */
  alias: boolean;
  /** True when `raw` is set but is neither a canonical name nor a known alias. */
  unknown: boolean;
}

/** Normalises a `RUNNER_DRIVER` / explicit driver-type value. Pure; reads no environment. */
export function normalizeRunnerDriver(value: string | null | undefined): NormalizedRunnerDriver {
  const raw = (value || "").trim().toLowerCase() || null;
  if (!raw) return { driver: null, raw: null, alias: false, unknown: false };
  if (raw === "webhook" || raw === "ssh" || raw === "queue" || raw === "local" || raw === "mock") {
    return { driver: raw, raw, alias: false, unknown: false };
  }
  const aliased = RUNNER_DRIVER_ALIASES[raw];
  if (aliased) return { driver: aliased, raw, alias: true, unknown: false };
  return { driver: null, raw, alias: false, unknown: true };
}

export interface RunnerConfigStatus {
  mode: RunnerMode;
  /** Host (and port) of RUNNER_URL, or the SSH host. Never a path, credentials or secret. */
  urlHost: string | null;
  secretConfigured: boolean;
  /** `RUNNER_DRIVER` exactly as configured (lower-cased), or null when unset. Never a secret. */
  configuredDriver: string | null;
  /** Non-fatal configuration notes (accepted aliases, ignored legacy names). */
  warnings: string[];
  /** Set when deploys cannot work with this configuration; an actionable message. */
  problem?: string;
}

export interface RunnerHealth {
  online: boolean;
  /** Coarse probe outcome: reachable, unreachable/timed out, or nothing configured to probe. */
  status: "online" | "offline" | "timeout" | "not_configured";
  /** Runner configuration problem, when deploys cannot work as configured. */
  configProblem?: string;
  /** Non-fatal configuration notes (accepted aliases, ignored legacy names). */
  warnings?: string[];
  latencyMs?: number;
  uptime?: number;
  activeJobs?: number;
  error?: string;
  /** Build toolchain the runner reports on /health (absent on runners older than the buildx self-install). */
  toolchain?: RunnerToolchain;
  /** Runner release from /health; null for runners older than 1.4.0, which did not report one. */
  version?: string | null;
  /** True when the runner is older than MIN_RUNNER_VERSION: the host must update its image. */
  outdated?: boolean;
  /** Last result of a host auto-updater, when one runs (legacy Alibaba rollback kit only; the live EC2 kit updates manually via deploy/aws/ec2/deploy.sh and does not report this). */
  update?: { result: string; checkedAt: string; commit?: string; message?: string } | null;
  /** Allowlisted tunnel state from /health (driver + status enum only; no endpoints/hosts). */
  tunnel?: { driver: string; status: string };
  /** Host resources from /health (runner >= 1.9.0): RAM/swap, heap cap, build concurrency, builder limits. */
  resources?: RunnerResources;
  /** Per-node pool health when RUNNER_URLS configures >1 runner (least-loaded first). */
  runners?: Array<{ id: string; host: string; online: boolean; eligible: boolean; score: number | null; version?: string | null; error?: string }>;
}

export interface RunnerResources {
  ramTotalMb: number;
  ramFreeMb: number;
  ramUsedMb: number;
  swapTotalMb: number | null;
  swapFreeMb: number | null;
  swapUsedMb: number | null;
  cpus: number;
  load1: number;
  heapCapMb: number;
  concurrency: { limit: number; active: number; waiting: number };
  builder: {
    name: string;
    capsEnabled: boolean;
    memoryMb: number | null;
    memorySwapMb: number | null;
    cpuLimit: number | null;
    maxParallelism: number | null;
    fingerprint: string | null;
  };
}

const TUNNEL_STATUSES = new Set(["RUNNING", "RECONNECTING", "DEGRADED", "STARTING", "STOPPED", "ERROR"]);

function parseTunnel(value: unknown): RunnerHealth["tunnel"] {
  if (!value || typeof value !== "object") return undefined;
  const t = value as Record<string, unknown>;
  if (typeof t.status !== "string" || !TUNNEL_STATUSES.has(t.status)) return undefined;
  return { driver: typeof t.driver === "string" ? t.driver.slice(0, 32) : "unknown", status: t.status };
}

/** Allowlisted numeric resource snapshot from /health; anything malformed is dropped. */
function parseResources(value: unknown): RunnerResources | undefined {
  if (!value || typeof value !== "object") return undefined;
  const r = value as Record<string, unknown>;
  const num = (v: unknown): number | null =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v * 100) / 100 : null;
  const req = (v: unknown): number => num(v) ?? 0;
  const concurrency = (r.concurrency && typeof r.concurrency === "object" ? r.concurrency : {}) as Record<string, unknown>;
  const builder = (r.builder && typeof r.builder === "object" ? r.builder : {}) as Record<string, unknown>;
  if (num(r.ramTotalMb) === null) return undefined;
  return {
    ramTotalMb: req(r.ramTotalMb),
    ramFreeMb: req(r.ramFreeMb),
    ramUsedMb: req(r.ramUsedMb),
    swapTotalMb: num(r.swapTotalMb),
    swapFreeMb: num(r.swapFreeMb),
    swapUsedMb: num(r.swapUsedMb),
    cpus: req(r.cpus),
    load1: req(r.load1),
    heapCapMb: req(r.heapCapMb),
    concurrency: { limit: req(concurrency.limit), active: req(concurrency.active), waiting: req(concurrency.waiting) },
    builder: {
      name: typeof builder.name === "string" ? builder.name.slice(0, 64) : "syncbay-builder",
      capsEnabled: builder.capsEnabled === true,
      memoryMb: num(builder.memoryMb),
      memorySwapMb: num(builder.memorySwapMb),
      cpuLimit: num(builder.cpuLimit),
      maxParallelism: num(builder.maxParallelism),
      fingerprint: typeof builder.fingerprint === "string" ? builder.fingerprint.slice(0, 32) : null,
    },
  };
}

/** Oldest runner release this control plane is written for (see runner/src/version.ts). */
export const MIN_RUNNER_VERSION = "1.11.9";

/** Compares dotted versions ("1.3.0" < "1.4.0"); a missing version counts as older. */
export function isRunnerOutdated(version: string | null | undefined, min = MIN_RUNNER_VERSION): boolean {
  if (!version) return true;
  const a = version.split(".").map((n) => parseInt(n, 10) || 0);
  const b = min.split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) < (b[i] ?? 0);
  }
  return false;
}

export interface RunnerToolchain {
  docker: boolean;
  buildx: string | null;
  nixpacks: string | null;
}

function parseUpdate(raw: unknown): RunnerHealth["update"] {
  if (!raw || typeof raw !== "object") return null;
  const u = raw as Record<string, unknown>;
  if (typeof u.result !== "string") return null;
  const str = (v: unknown, n: number) => (typeof v === "string" && v ? v.slice(0, n) : undefined);
  return { result: u.result.slice(0, 32), checkedAt: str(u.checkedAt, 40) ?? "", commit: str(u.commit, 40), message: str(u.message, 400) };
}

function parseToolchain(raw: unknown): RunnerToolchain | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const t = raw as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" && v ? v.slice(0, 120) : null);
  return { docker: t.docker === true, buildx: str(t.buildx), nixpacks: str(t.nixpacks) };
}

const RUNNER_NOT_CONFIGURED = "RUNNER_NOT_CONFIGURED";
const HEALTH_TIMEOUT_MS = 3000;
const RUNNER_DOC = "deploy/aws/runner/README.md";

/** A runner configuration problem: deploys and instance control cannot work until it is fixed. */
export class RunnerConfigError extends Error {
  readonly code = RUNNER_NOT_CONFIGURED;

  constructor(message: string) {
    super(message);
    this.name = "RunnerConfigError";
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export function isRunnerConfigError(err: unknown): err is RunnerConfigError {
  return err instanceof RunnerConfigError || (err as { code?: unknown } | null)?.code === RUNNER_NOT_CONFIGURED;
}

const isProduction = () => process.env.NODE_ENV === "production";
const isVercel = () => Boolean(process.env.VERCEL);
const isServerless = () => isVercel() || Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME);
const where = () =>
  isVercel() ? "in the Vercel environment" : isServerless() ? "in the AWS Amplify environment" : "in the control plane's environment";
const apply = () =>
  isVercel() ? "and redeploy the Vercel project." : isServerless() ? "and redeploy the Amplify app." : "and restart the control plane.";

export function runnerSecretConfigured(): boolean {
  return Boolean(process.env.RUNNER_WEBHOOK_SECRET || process.env.RUNNER_SECRET || process.env.SYNCBAY_WEBHOOK_SECRET);
}

/** Same precedence as `getRunnerDriver()` with no explicit driver type. `mock` is the local driver with a mock pipeline. */
function selectedDriver(): RunnerDriverName {
  const { driver } = normalizeRunnerDriver(process.env.RUNNER_DRIVER);
  if (driver === "mock") return "mock";
  if (driver === "local" || process.env.RUNNER_FORCE_LOCAL === "true") return "local";
  const queueMode = (process.env.RUNNER_QUEUE_MODE || "").trim().toLowerCase();
  const pullMode = queueMode === "pull" || queueMode === "true";
  if (driver === "webhook" || ((process.env.RUNNER_URL || process.env.RUNNER_URLS) && !pullMode && driver !== "queue" && driver !== "ssh" && !driver)) {
    return "webhook";
  }
  if (driver === "queue" || (pullMode && driver !== "ssh")) return "queue";
  if (driver === "ssh") return "ssh";
  return "local";
}

/**
 * Whether a failed remote dispatch may fall back to the in-process local driver.
 *
 * `RUNNER_FALLBACK_LOCAL` is the canonical switch. The legacy `RUNNER_FALLBACK` name is
 * honoured when the canonical one is unset: `local` enables the fallback, anything naming
 * a remote target (`amplify`, `ec2`, `webhook`, …) or `none`/`off`/`false` disables it —
 * there is no Amplify/EC2 fallback driver, so the deployment must fail honestly instead
 * of silently running in-process. On a serverless control plane (Vercel/Amplify) the
 * local driver is simulated, so the fallback defaults OFF there and in production;
 * it only defaults on for a self-hosted/dev control plane.
 */
export function runnerFallbackLocalEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.RUNNER_FORCE_REMOTE === "true") return false;
  // Fail closed in production: an explicit RUNNER_FALLBACK_LOCAL=true (or legacy
  // RUNNER_FALLBACK=local) must not turn a failed remote dispatch into a simulated
  // in-process deployment on the production control plane.
  if ((env.NODE_ENV as string | undefined) === "production") return false;
  const explicit = (env.RUNNER_FALLBACK_LOCAL || "").trim().toLowerCase();
  if (explicit) return explicit !== "false" && explicit !== "0" && explicit !== "off" && explicit !== "no";
  const legacy = (env.RUNNER_FALLBACK || "").trim().toLowerCase();
  if (legacy) return legacy === "local" || legacy === "in-process" || legacy === "inprocess";
  const serverless = Boolean(env.VERCEL || env.AWS_LAMBDA_FUNCTION_NAME);
  return !serverless && env.NODE_ENV !== "production";
}

/** Non-fatal notes about accepted-but-noncanonical runner env values. */
function configWarnings(): string[] {
  const warnings: string[] = [];
  const { driver, raw, alias } = normalizeRunnerDriver(process.env.RUNNER_DRIVER);
  if (alias && raw && driver) {
    warnings.push(
      `RUNNER_DRIVER=${raw} is treated as RUNNER_DRIVER=${driver}; set the canonical value (webhook | queue | ssh | local | mock) ${where()} ${apply()}`
    );
  }
  const legacyFallback = (process.env.RUNNER_FALLBACK || "").trim().toLowerCase();
  if (legacyFallback && !(process.env.RUNNER_FALLBACK_LOCAL || "").trim()) {
    warnings.push(
      `RUNNER_FALLBACK=${legacyFallback} is not a Syncbay setting; it is interpreted as RUNNER_FALLBACK_LOCAL=${runnerFallbackLocalEnabled()}. ` +
        `Set RUNNER_FALLBACK_LOCAL=false in production ${where()} ${apply()}`
    );
  }
  return warnings;
}

/** The message for a `RUNNER_DRIVER` value that is neither canonical nor a known alias. */
export function unknownDriverMessage(raw: string): string {
  return (
    `Runner not configured: RUNNER_DRIVER=${raw} ${where()} is not a known runner driver. ` +
    `Set RUNNER_DRIVER to webhook (EC2/remote runner over RUNNER_URL), queue (pull-mode runners), ssh, local or mock ${apply()}`
  );
}

/** True when deploys go to a remote runner (webhook, SSH or pull queue), not the in-process driver. */
export function isRemoteRunnerConfigured(): boolean {
  const driver = selectedDriver();
  return driver === "webhook" || driver === "ssh" || driver === "queue";
}

/** RUNNER_URL with a scheme and without trailing slashes (same normalisation as `runner-client.ts`), or null. */
function runnerBaseUrl(): string | null {
  const raw = process.env.RUNNER_URL?.trim();
  if (!raw) return null;
  const withScheme = /^https?:\/\//i.test(raw)
    ? raw
    : /^(localhost|127\.|0\.0\.0\.0)/.test(raw)
    ? `http://${raw}`
    : `https://${raw}`;
  return withScheme.replace(/\/+$/, "");
}

function runnerUrlHost(): string | null | undefined {
  const base = runnerBaseUrl();
  if (!base) return null;
  try {
    const url = new URL(base);
    return url.protocol === "http:" || url.protocol === "https:" ? url.host : undefined;
  } catch {
    return undefined; // set but unparseable
  }
}

function missingSecretMessage(driver: ReturnType<typeof selectedDriver>): string {
  const platform = isVercel() ? "Vercel" : "AWS Amplify";
  const fix = `Set the same secret for the runner and ${platform} (see ${RUNNER_DOC}) ${apply()}`;
  if (driver === "webhook") {
    const lead = process.env.RUNNER_URL ? "RUNNER_URL is set" : "RUNNER_DRIVER=webhook is set";
    return `Runner not configured: ${lead} but RUNNER_SECRET is missing ${where()}. ${fix}`;
  }
  if (driver === "ssh") return `Runner not configured: RUNNER_DRIVER=ssh is set but RUNNER_SECRET is missing ${where()}. ${fix}`;
  if (driver === "queue") {
    return `Runner not configured: pull-mode runners (RUNNER_QUEUE_MODE=pull) are enabled but RUNNER_SECRET is missing ${where()}, so no runner can authenticate to claim jobs. ${fix}`;
  }
  return `Runner not configured: RUNNER_SECRET is missing ${where()}, so runner requests cannot be signed in production. ${fix}`;
}

/** The message `resolveRunnerSecret()` throws in production when no runner secret is set. */
export function missingRunnerSecretMessage(): string {
  return missingSecretMessage(selectedDriver());
}

/** The message `getRunnerDriver()` throws in production for a webhook runner without RUNNER_URL. */
export function missingRunnerUrlMessage(): string {
  return `Runner not configured: RUNNER_DRIVER=webhook is set but RUNNER_URL is missing ${where()}. Set RUNNER_URL to the runner's public URL (https://<RUNNER_DOMAIN> see ${RUNNER_DOC}) ${apply()}`;
}

/**
 * Which runner deploys will use, and why they cannot work if they cannot. No secret values.
 * Problems are only reported where the code refuses to run: a missing secret or URL matters in
 * production; outside production the drivers fall back to dev defaults.
 */
export function getRunnerConfigStatus(): RunnerConfigStatus {
  const driver = selectedDriver();
  const secretConfigured = runnerSecretConfigured();
  const prod = isProduction();
  const host = runnerUrlHost();
  const urlHost = host ?? null;
  const normalized = normalizeRunnerDriver(process.env.RUNNER_DRIVER);
  const base = { urlHost, secretConfigured, configuredDriver: normalized.raw, warnings: configWarnings() };

  // Explicit local fallback in production is a misconfiguration, not a mode: it would
  // mask a failed remote dispatch with a simulated deployment. It is ignored at
  // runtime (runnerFallbackLocalEnabled) and reported here so it gets removed.
  const fallbackExplicit =
    ["true", "1", "yes", "on"].includes((process.env.RUNNER_FALLBACK_LOCAL || "").trim().toLowerCase()) ||
    ["local", "in-process", "inprocess"].includes((process.env.RUNNER_FALLBACK || "").trim().toLowerCase());
  if (prod && fallbackExplicit && process.env.RUNNER_FORCE_REMOTE !== "true") {
    return {
      mode: (driver === "mock" ? "simulated" : driver) as RunnerMode,
      ...base,
      problem:
        `Runner not configured: local fallback is enabled ${where()} (RUNNER_FALLBACK_LOCAL / RUNNER_FALLBACK=local), ` +
        `which is disabled in production so failed dispatches cannot become simulated deployments. ` +
        `Set RUNNER_FALLBACK_LOCAL=false ${apply()}`,
    };
  }

  // An unrecognised driver name must never silently select local/simulated deploys.
  if (normalized.unknown && normalized.raw) {
    return { mode: "simulated", ...base, problem: unknownDriverMessage(normalized.raw) };
  }

  if (driver === "mock") {
    const status: RunnerConfigStatus = { mode: "simulated", ...base };
    if (prod) {
      status.problem =
        `Runner not configured: RUNNER_DRIVER=${normalized.raw || "mock"} selects the simulated mock driver, ` +
        `which is disabled in production. Set RUNNER_DRIVER=webhook, RUNNER_URL to the runner's public URL ` +
        `and the same RUNNER_SECRET on both sides (see ${RUNNER_DOC}) ${apply()}`;
    }
    return status;
  }
  if (driver === "local") {
    // The in-process pipeline uses MockPipelineExecutor on serverless hosts without RUNNER_URL.
    const simulated = isServerless() && !process.env.RUNNER_URL && !process.env.RUNNER_URLS;
    const status: RunnerConfigStatus = { mode: simulated ? "simulated" : "local", ...base };
    if (prod && process.env.RUNNER_FORCE_LOCAL === "true") {
      status.problem =
        `Runner not configured: RUNNER_FORCE_LOCAL=true forces the in-process driver, which is disabled ` +
        `in production. Unset RUNNER_FORCE_LOCAL and set RUNNER_DRIVER=webhook with RUNNER_URL and ` +
        `RUNNER_SECRET (see ${RUNNER_DOC}) ${apply()}`;
    } else if (simulated && prod) {
      // Explicit RUNNER_DRIVER=local cannot bypass this: on a serverless production
      // control plane the local driver only simulates deployments.
      status.problem =
        `Runner not configured: no runner is set ${where()}, so deployments would only be simulated. ` +
        `Set RUNNER_DRIVER=webhook, RUNNER_URL to the runner's public URL and the same RUNNER_SECRET on both sides (see ${RUNNER_DOC}) ${apply()}`;
    }
    return status;
  }

  if (driver === "webhook") {
    const status: RunnerConfigStatus = { mode: "webhook", ...base };
    if (host === undefined) {
      status.problem = `Runner not configured: RUNNER_URL ${where()} is not a valid http(s) URL. Set it to the runner's public URL (https://<RUNNER_DOMAIN> see ${RUNNER_DOC}) ${apply()}`;
    } else if (prod && !process.env.RUNNER_URL && !process.env.RUNNER_URLS && !secretConfigured) {
      const platform = isVercel() ? "Vercel" : "AWS Amplify";
      status.problem = `Runner not configured: RUNNER_DRIVER=webhook is set but RUNNER_URL and RUNNER_SECRET are missing ${where()}. Set RUNNER_URL to the runner's public URL and configure the same RUNNER_SECRET for the runner and ${platform} (see ${RUNNER_DOC}) ${apply()}`;
    } else if (prod && !process.env.RUNNER_URL && !process.env.RUNNER_URLS) {
      status.problem = missingRunnerUrlMessage();
    } else if (prod && !secretConfigured) {
      status.problem = missingSecretMessage(driver);
    }
    return status;
  }

  if (driver === "ssh") {
    const sshHost = process.env.RUNNER_SSH_HOST?.trim() || null;
    const status: RunnerConfigStatus = { mode: "ssh", ...base, urlHost: sshHost };
    if (prod && !sshHost) {
      status.problem = `Runner not configured: RUNNER_DRIVER=ssh is set but RUNNER_SSH_HOST is missing ${where()}. Set RUNNER_SSH_HOST (and RUNNER_SSH_USER / RUNNER_SSH_KEY_PATH) to the runner host ${apply()}`;
    } else if (prod && !secretConfigured) {
      status.problem = missingSecretMessage(driver);
    }
    return status;
  }

  // Pull queue: runners claim jobs from the control plane with HMAC-signed requests.
  const status: RunnerConfigStatus = { mode: "queue", ...base };
  if (prod && !secretConfigured) status.problem = missingSecretMessage(driver);
  return status;
}

/** Deploy preflight: throws `RunnerConfigError` (with the actionable message) when deploys cannot work. */
export function assertRunnerConfigured(): RunnerConfigStatus {
  const status = getRunnerConfigStatus();
  if (status.problem) throw new RunnerConfigError(status.problem);
  return status;
}

const finite = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/** Health-probe budget: short by design so a hung runner never stalls a status read. */
export function runnerHealthTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.RUNNER_HEALTH_TIMEOUT_MS);
  return Number.isFinite(n) && n > 0 ? Math.min(10_000, Math.max(500, n)) : HEALTH_TIMEOUT_MS;
}

/**
 * Probes the runner daemon's unauthenticated `GET {RUNNER_URL}/health` (3 s timeout,
 * `RUNNER_HEALTH_TIMEOUT_MS` to tune). The daemon answers /health before reading any
 * request body and independently of running builds, so a timeout here means the daemon
 * or its ingress (DNS/Caddy/tunnel) is down — not that a build is busy.
 * Without RUNNER_URL there is nothing to probe: the in-process driver counts as online, every
 * other mode reports why it cannot be checked.
 */
async function probeRunnerHealth(baseOverride?: string): Promise<RunnerHealth> {
  const config = getRunnerConfigStatus();
  const meta = {
    ...(config.problem ? { configProblem: config.problem } : {}),
    ...(config.warnings.length ? { warnings: config.warnings } : {}),
  };
  const base = baseOverride ?? runnerBaseUrl();
  if (!base) {
    const { mode } = config;
    if (mode === "local") return { online: true, status: "online", ...meta };
    if (mode === "simulated") return { online: false, status: "not_configured", error: "No runner configured: deployments are simulated", ...meta };
    if (mode === "queue") return { online: false, status: "not_configured", error: "Pull-mode runners connect to the control plane; set RUNNER_URL to probe one", ...meta };
    if (mode === "ssh") return { online: false, status: "not_configured", error: "SSH runners have no HTTP health endpoint; set RUNNER_URL to probe one", ...meta };
    return { online: false, status: "not_configured", error: "RUNNER_URL is not set", ...meta };
  }
  if (runnerUrlHost() === undefined) {
    return { online: false, status: "not_configured", error: "RUNNER_URL is not a valid http(s) URL", ...meta };
  }

  const timeoutMs = runnerHealthTimeoutMs();
  const started = Date.now();
  try {
    const res = await fetch(`${base}/health`, {
      method: "GET",
      headers: { accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
    const latencyMs = Date.now() - started;
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      const hint =
        res.status === 530
          ? " (Cloudflare tunnel is not connected)"
          : res.status === 502 || res.status === 503 || res.status === 504
            ? " (runner daemon or its reverse proxy is not answering; check the runner host and that RUNNER_URL DNS points at it, not at the control plane)"
            : res.status === 404
              ? " (host answered but is not a Syncbay runner; RUNNER_URL DNS may be captured by the *.syncbay.app wildcard)"
              : "";
      return { online: false, status: "offline", latencyMs, error: `Runner /health returned HTTP ${res.status}${hint}`, ...meta };
    }
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || body.status !== "ok") {
      return { online: false, status: "offline", latencyMs, error: "Runner /health did not answer like a Syncbay runner", ...meta };
    }
    const version = typeof body.version === "string" ? body.version.slice(0, 32) : null;
    return {
      online: true,
      status: "online",
      latencyMs,
      uptime: finite(body.uptime),
      activeJobs: finite(body.activeJobs),
      toolchain: parseToolchain(body.toolchain),
      version,
      outdated: isRunnerOutdated(version),
      update: parseUpdate(body.update),
      tunnel: parseTunnel(body.tunnel),
      resources: parseResources(body.resources),
      ...meta,
    };
  } catch (err) {
    const e = err as { name?: string; message?: string; cause?: { code?: string } };
    const timedOut = e?.name === "TimeoutError" || e?.name === "AbortError";
    return {
      online: false,
      status: timedOut ? "timeout" : "offline",
      latencyMs: Date.now() - started,
      error: timedOut
        ? `Runner /health timed out after ${timeoutMs} ms (daemon or ingress down; builds do not block /health)`
        : `Runner unreachable: ${e?.cause?.code || e?.message || String(err)}`,
      ...meta,
    };
  }
}

/**
 * Pool-aware health: probes every configured runner in parallel and reports
 * the least-loaded eligible node as the headline health, with per-node detail
 * in `runners`. Online when at least one runner is eligible — one dead host
 * no longer takes the whole platform's status (or dispatch) down with it.
 */
export async function checkRunnerHealth(): Promise<RunnerHealth> {
  const { parseRunnerPool, rankRunners, scoreRunnerHealth, breakerOpen } = await import("./runner-pool");
  const nodes = parseRunnerPool();
  if (nodes.length <= 1) return probeRunnerHealth(nodes[0]?.url);
  const probed = await Promise.all(
    nodes.map(async (node) => {
      const health = await probeRunnerHealth(node.url).catch(
        (err: Error): RunnerHealth => ({ online: false, status: "offline", error: err.message })
      );
      const scored = scoreRunnerHealth(health, node.weight);
      const open = breakerOpen(node.id);
      return {
        node,
        health,
        score: open ? Infinity : scored.score,
        eligible: scored.eligible && !open,
        reason: open ? "circuit breaker open" : scored.reason,
      };
    })
  );
  const ranked = rankRunners(probed);
  const best = ranked.find((r) => r.eligible) ?? ranked[0];
  const runners = ranked.map((r) => ({
    id: r.node.id,
    host: (() => { try { return new URL(r.node.url).host; } catch { return r.node.url; } })(),
    online: r.health.online,
    eligible: r.eligible,
    score: Number.isFinite(r.score) ? Math.round(r.score * 100) / 100 : null,
    version: r.health.version ?? null,
    ...(r.eligible ? {} : { error: r.reason || r.health.error || "ineligible" }),
  }));
  if (!best?.eligible) {
    return {
      online: false,
      status: ranked.some((r) => r.health.status === "timeout") ? "timeout" : "offline",
      error: `All ${nodes.length} runners offline or ineligible: ${runners.map((r) => `${r.id} (${r.error || "offline"})`).join(", ")}`,
      runners,
    };
  }
  return { ...best.health, runners };
}

/** Health of every pool node, ranked least-loaded first (dispatch scheduling). */
let poolHealthCache: { at: number; value: Awaited<ReturnType<typeof probeRunnerPoolHealth>> } | null = null;

export async function checkRunnerPoolHealth() {
  // 3 s cache: status polls must not stampede a saturated runner with probes.
  if (poolHealthCache && Date.now() - poolHealthCache.at < 3_000) return poolHealthCache.value;
  const value = await probeRunnerPoolHealth();
  poolHealthCache = { at: Date.now(), value };
  return value;
}

async function probeRunnerPoolHealth() {
  const { parseRunnerPool, rankRunners, scoreRunnerHealth, breakerOpen } = await import("./runner-pool");
  const nodes = parseRunnerPool();
  const probed = await Promise.all(
    nodes.map(async (node) => {
      const health = await probeRunnerHealth(node.url).catch(
        (err: Error): RunnerHealth => ({ online: false, status: "offline", error: err.message })
      );
      const scored = scoreRunnerHealth(health, node.weight);
      const open = breakerOpen(node.id);
      return { node, health, score: open ? Infinity : scored.score, eligible: scored.eligible && !open, reason: open ? "circuit breaker open" : scored.reason };
    })
  );
  return rankRunners(probed);
}
