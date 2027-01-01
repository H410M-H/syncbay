/**
 * Syncbay Runner Agent Daemon — Entrypoint
 *
 * Provides:
 * 1. HTTP Server for REST Webhook Dispatch with HMAC SHA-256 verification.
 * 2. Real-time Server-Sent Events (SSE) log streaming (/api/builds/:jobId/logs).
 * 3. Container lifecycle management (/api/containers/:containerId/stop).
 * 4. Asynchronous Queue Poller loop for long-running builds.
 * 5. Daemon health monitoring (/health).
 */

import * as http from "node:http";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { BuildPipeline, DefaultPipelineExecutor, buildConcurrencySnapshot, buildMemoryMb, prewarmBaseImages, type PipelineResult } from "./pipeline.ts";
import { PortManager, defaultPortManager } from "./port-manager.ts";
import { createTunnelDriver, type TunnelDriver, type TunnelDriverConfig } from "./tunnel-driver.ts";
import { isValidIngressHostname } from "./tunnel-config.ts";
import { NonceCache, verifyAndConsumeAny, verifyCanonicalSignatureAny } from "./request-auth.ts";
import { JobPullConsumer } from "./job-consumer.ts";
import { PROXY_AUTH_HEADER, parseTargetPort, resolveProxyAuthMode, verifyProxyAuthAny, type ProxyAuthMode } from "./proxy-auth.ts";
import {
  DIRECT_INGRESS_STRIP_HEADERS,
  HostIngressTable,
  IngressRateLimiter,
  directIngressClientIp,
  isPlatformOnlyPath,
  isTenantIngressHost,
  normalizeIngressHost,
  parseIngressSnapshot,
  resolveHostIngressMode,
  resolveIngressRatePerMinute,
  tenantUpstreamPathname,
  tlsAskAllowed,
  type HostIngressMode,
} from "./host-ingress.ts";
import {
  resolveRunnerSecrets,
  secretFingerprint,
  verifyRunnerSecretHeaders,
  type RunnerSecretEntry,
  type RunnerSecretSlot,
} from "./runner-secrets.ts";

/** Max clock skew / replay window for signed requests. */
/** Dev-only fallback secret; the daemon refuses to start without RUNNER_SECRET in production. */
const DEV_RUNNER_SECRET = "syncbay-runner-secret";

/**
 * Accepted secret slots for verification: current (explicit config, else
 * `RUNNER_WEBHOOK_SECRET` / `RUNNER_SECRET` / `SYNCBAY_WEBHOOK_SECRET`), plus
 * verify-only `RUNNER_SECRET_NEXT` / `RUNNER_SECRET_PREVIOUS` for rotation.
 * Only the current secret is ever used to sign or send outbound.
 */
function resolveDaemonSecrets(config: DaemonConfig): RunnerSecretEntry[] {
  const entries = resolveRunnerSecrets({
    current: config.webhookSecret,
    next: config.webhookSecretNext ?? config.runnerSecretNext,
    previous: config.webhookSecretPrevious ?? config.runnerSecretPrevious,
  });
  if (entries.some((entry) => entry.slot === "current")) return entries;
  if (process.env.NODE_ENV === "production") {
    throw new Error("[runner-daemon] RUNNER_SECRET must be set in production");
  }
  return [{ slot: "current", secret: DEV_RUNNER_SECRET }, ...entries];
}
import { RunnerServices } from "./services.ts";
import { RUNNER_VERSION } from "./version.ts";
import { readUpdateStatus } from "./update-status.ts";
import { handleMetricsRequest } from "./metrics.ts";
import { hostResources } from "./health-resources.ts";
import { TrafficStats, getDefaultTrafficStats, handleTrafficRequest, identityForPort } from "./traffic.ts";
import { sanitizeVolumes } from "./volumes.ts";
import { ensureBuildx, getToolchainStatus } from "./build-hints.ts";

export interface DaemonConfig {
  port?: number;
  host?: string;
  /** Current secret: the only one used for signing/outbound. Defaults to the current-secret env aliases. */
  webhookSecret?: string;
  /** Verify-only incoming secret for rotation; defaults to `RUNNER_SECRET_NEXT` (`""` disables). */
  webhookSecretNext?: string;
  /** Verify-only outgoing secret for rotation; defaults to `RUNNER_SECRET_PREVIOUS` (`""` disables). */
  webhookSecretPrevious?: string;
  /** Alias of `webhookSecretNext`. */
  runnerSecretNext?: string;
  /** Alias of `webhookSecretPrevious`. */
  runnerSecretPrevious?: string;
  queueMode?: boolean;
  pollIntervalMs?: number;
  portManager?: PortManager;
  pipeline?: BuildPipeline;
  tunnelConfig?: TunnelDriverConfig;
  tunnelDriver?: TunnelDriver;
  services?: RunnerServices;
  /** Proxied-traffic counters (runner/src/traffic.ts); defaults to the process-wide store. */
  traffic?: TrafficStats;
  /** `x-syncbay-proxy-auth` check for proxied traffic; defaults to `RUNNER_PROXY_AUTH` (required). */
  proxyAuth?: ProxyAuthMode;
  /** Direct Host-based tenant ingress; defaults to `RUNNER_HOST_INGRESS` (off). */
  hostIngress?: HostIngressMode;
  /** Direct-ingress per-(host, IP) request budget; defaults to `RUNNER_INGRESS_RATE_PER_MIN` (1200). */
  ingressRatePerMinute?: number;
}

export interface JobState {
  jobId: string;
  status: "QUEUED" | "BUILDING" | "ACTIVE" | "FAILED" | "CANCELLED";
  logs: string[];
  containerId?: string;
  assignedPort?: number;
  replicaPorts?: number[];
  strategy?: "dockerfile" | "template" | "nixpacks" | "prebuilt" | "prebuilt-tarball";
  stack?: string;
  startedAt: string;
  /** Last log/progress time; exposed so the control plane can tell building from hung. */
  lastProgressAt?: string;
  /** Log lines dropped from the ring buffer; totalLogs = logLinesDropped + logs.length. */
  logLinesDropped?: number;
  completedAt?: string;
  error?: string;
  exitCode?: number;
  /** Public hostnames routed to this job's port through the tunnel ingress. */
  hostnames?: string[];
  /** True when the pipeline ran with a mock executor (no real process). */
  simulated?: boolean;
  /** Port the app listens on inside its container, when the pipeline had to detect it. */
  containerPort?: number;
  /** Control-plane ids from the build payload (traffic attribution). */
  deploymentId?: string;
  serviceId?: string;
  sseClients: Set<http.ServerResponse>;
}

/** Shown to visitors while an app does not answer (crashed, restarting or redeploying). */
const APP_UNAVAILABLE_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="refresh" content="15"><title>Restarting…</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:system-ui,sans-serif;background:#0b0d12;color:#e6e8ee}
main{max-width:30rem;padding:2rem;text-align:center}h1{font-size:1.4rem;margin:0 0 .5rem}p{color:#9aa3b2;line-height:1.5}</style></head>
<body><main><h1>This app is restarting</h1><p>It did not answer just now. Syncbay restarts apps that stop responding automatically; this page reloads every 15 seconds.</p></main></body></html>`;

/** A start-up probe path from the build request: "/" followed by URL path characters, at most 200; else the default. */
export function sanitizeHealthPath(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  return /^\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]{0,199}$/.test(value) ? value : undefined;
}

/** Request-body budgets. Daemon API payloads are JSON (build params incl. env vars);
 *  proxied customer traffic is buffered too, so it gets a larger but finite cap —
 *  an unbounded body on a small runner host is an OOM that also kills /health. */
export const MAX_API_BODY_BYTES = 10 * 1024 * 1024;
export const MAX_PROXY_BODY_BYTES = 64 * 1024 * 1024;
export const BODY_READ_TIMEOUT_MS = 60_000;

/**
 * Customer-traffic proxy budgets. The path is browser → Vercel wildcard rewrite →
 * runner Caddy (TLS) → this daemon → app container, often from a high-RTT mobile
 * network, so every hop's idle timeout must expire in a known order: Caddy's
 * upstream pool (90 s, deploy/aws/ec2/Caddyfile) closes first, then this server
 * (125 s). The previous 5 s keep-alive meant Caddy routinely reused a socket the
 * daemon had already closed; the resulting reset surfaced in Chrome as
 * "This page couldn't load" while a fresh curl connection returned 200.
 */
export const PROXY_UPSTREAM_HEADER_TIMEOUT_MS = 30_000;
export const PROXY_IDEMPOTENT_RETRIES = 2;
const PROXY_RETRY_DELAYS_MS = [150, 400];
const IDEMPOTENT_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
/** Connection-level failures that happen before any response byte: safe to replay idempotent requests. */
const RETRYABLE_PROXY_ERRORS = new Set(["ECONNRESET", "ECONNREFUSED", "EPIPE", "ETIMEDOUT", "EAI_AGAIN"]);

/**
 * Shared keep-alive pool to app containers: a page load is dozens of asset
 * requests, and a fresh TCP handshake per asset (previous behaviour, Node's
 * default agent) multiplies latency and reset exposure on the last hop.
 * Pooled sockets can still go stale (apps close idle sockets after ~5 s), which
 * is why idempotent requests retry below instead of failing the page load.
 */
const proxyAgent = new http.Agent({
  keepAlive: true,
  keepAliveMsecs: 1_000,
  maxSockets: 64,
  maxFreeSockets: 16,
  timeout: 60_000,
});

/** Hop-by-hop headers (RFC 9110 §7.6.1) must never be forwarded by a proxy. */
const HOP_BY_HOP_HEADERS = [
  "connection",
  "keep-alive",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "proxy-authorization",
  "proxy-authenticate",
];

export function stripHopByHopHeaders(headers: http.IncomingHttpHeaders): http.OutgoingHttpHeaders {
  const out: http.OutgoingHttpHeaders = { ...headers };
  // Headers named by the Connection header are hop-by-hop too.
  const named = String(headers["connection"] || "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  for (const name of [...HOP_BY_HOP_HEADERS, ...named]) delete out[name];
  return out;
}

/**
 * The only content codings allowed on the runner → app hop.
 *
 * Customer traffic arrives through a Vercel edge rewrite, and Vercel cannot
 * decode a zstd/br upstream body: it dropped the body and Chrome showed an
 * empty "This page couldn't load" while curl returned 200. The control
 * plane already normalizes Accept-Encoding to "gzip, identity"
 * (src/lib/edge/forward-headers.ts) and Caddy encodes gzip only; repeating
 * it here means a direct-to-runner request, or any ingress that forwards the
 * browser's `gzip, deflate, br, zstd` verbatim, still cannot make a
 * customer app (Next.js) answer br/zstd. An explicit `gzip;q=0` refusal is
 * honoured with identity only.
 */
export function normalizeAcceptEncoding(value: string | string[] | undefined): string {
  const header = Array.isArray(value) ? value.join(",") : value || "";
  const refused = (coding: string) =>
    header.split(",").some((part) => {
      const [name, ...params] = part.split(";").map((s) => s.trim().toLowerCase());
      return name === coding && params.some((p) => /^q=0(?:\.0+)?$/.test(p));
    });
  if (refused("gzip")) return "identity";
  if (refused("identity")) return "gzip";
  return "gzip, identity";
}

/**
 * Internal routing params that must never reach a customer app or a browser.
 *
 * The control plane used to add ?__sb_port=<port> to the runner rewrite and
 * this daemon forwarded req.url verbatim, so the app saw the internal port
 * in its own URL. A Next.js app canonicalises RSC requests with a 307 that
 * preserves the query string, leaking /?__sb_port=10004&_rsc=… to the
 * browser; the client router then hard-navigated/looped on that URL and
 * Chrome showed "This page couldn't load" ~2 s after the styled page
 * rendered, while every asset returned 200 to curl. The edge no longer adds
 * the param (the signed x-target-port header carries it), and stripping it
 * here too covers older control planes and direct signed requests. Other
 * params keep their raw encoding and order.
 */
const INTERNAL_PROXY_PARAMS = new Set(["__sb_port", "__sb_host"]);

export function stripInternalProxyParams(pathWithQuery: string): string {
  const q = pathWithQuery.indexOf("?");
  if (q === -1) return pathWithQuery;
  const path = pathWithQuery.slice(0, q);
  const kept = pathWithQuery
    .slice(q + 1)
    .split("&")
    .filter((pair) => {
      if (!pair) return false;
      const key = pair.split("=", 1)[0];
      let decoded = key;
      try {
        decoded = decodeURIComponent(key.replace(/\+/g, " "));
      } catch {
        /* keep raw key */
      }
      return !INTERNAL_PROXY_PARAMS.has(decoded);
    });
  return kept.length ? `${path}?${kept.join("&")}` : path;
}

/**
 * A redirect Location from a customer app, made safe for the browser:
 * internal params are stripped, and an absolute URL pointing at the app's
 * own loopback address/port (apps that build redirects from their listen
 * address) becomes relative so it stays on the public service host instead
 * of sending the browser to 127.0.0.1:<port>. Genuine external redirects
 * keep their origin.
 */
export function sanitizeProxyLocation(location: string, targetPort: number): string {
  const trimmed = location.trim();
  if (!/^https?:\/\//i.test(trimmed)) return stripInternalProxyParams(trimmed);
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return stripInternalProxyParams(trimmed);
  }
  const host = parsed.hostname.toLowerCase();
  const internal =
    host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]" || parsed.port === String(targetPort);
  const pathWithQuery = stripInternalProxyParams(`${parsed.pathname}${parsed.search}`);
  return internal ? `${pathWithQuery}${parsed.hash}` : `${parsed.origin}${pathWithQuery}${parsed.hash}`;
}

/** Persisted job logs are capped so the synchronous disk save stays small and fast. */
export const MAX_PERSISTED_LOG_LINES = 1000;
/** In-memory job logs are a ring buffer: an unbounded log (verbose Next build)
 *  makes every status poll stringify megabytes on a saturated micro host,
 *  which is how status polling starts failing with fetch errors mid-build. */
export const MAX_JOB_LOG_LINES = 5000;
export const MAX_LOG_LINE_CHARS = 4000;

export class RequestBodyError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number
  ) {
    super(message);
    this.name = "RequestBodyError";
  }
}

export class RunnerDaemon {
  public readonly port: number;
  public readonly host: string;
  /** Current secret only: signing/outbound never use next/previous. */
  public readonly webhookSecret: string;
  /** Accepted verification slots (current + verify-only next/previous). Never serialised. */
  private readonly secretEntries: RunnerSecretEntry[];
  public readonly queueMode: boolean;
  public readonly pollIntervalMs: number;
  public readonly tunnelDriver: TunnelDriver;
  private readonly portManager: PortManager;
  private readonly pipeline: BuildPipeline;
  private readonly services: RunnerServices;
  public readonly traffic: TrafficStats;
  /** `required`: proxied requests need a valid `x-syncbay-proxy-auth` for their target port. */
  public readonly proxyAuth: ProxyAuthMode;
  /** Re-discovery of app containers that survived a daemon restart; awaited before a 404. */
  private adoption: Promise<unknown> = Promise.resolve();
  private readonly trafficIdentity = (port: number) => identityForPort(this.jobs.values(), port);

  private server: http.Server | null = null;
  /** /health must stay cheap during builds: the updater status file is read at most every 5 s. */
  private updateStatusCache: { at: number; value: ReturnType<typeof readUpdateStatus> } | null = null;
  private jobs: Map<string, JobState> = new Map();
  private pollTimer: NodeJS.Timeout | null = null;
  private cronTimer: NodeJS.Timeout | null = null;
  private readonly jobAbort = new Map<string, AbortController>();
  private pullConsumer: JobPullConsumer | null = null;
  private isShuttingDown: boolean = false;
  /** Nonces of accepted signed requests (all methods); see runner/src/request-auth.ts. */
  private readonly nonces = new NonceCache();
  /** Tunnel ingress: hostname → { port, jobId, containerId }. */
  private ingressRoutes: Map<string, { port: number; jobId: string; containerId?: string }> = new Map();
  /** Direct host ingress (runner/src/host-ingress.ts): mode, route table, rate floor. */
  public readonly hostIngress: HostIngressMode;
  private hostTable = new HostIngressTable();
  private readonly ingressRateLimiter: IngressRateLimiter;

  constructor(config: DaemonConfig = {}) {
    this.port = config.port ?? parseInt(process.env.RUNNER_PORT || "8080", 10);
    this.host = config.host || process.env.RUNNER_HOST || "0.0.0.0";
    this.secretEntries = resolveDaemonSecrets(config);
    this.webhookSecret = this.secretEntries.find((entry) => entry.slot === "current")!.secret;
    const queueEnv = (process.env.RUNNER_QUEUE_MODE || "").toLowerCase();
    this.queueMode = config.queueMode ?? (queueEnv === "pull" || queueEnv === "true");
    this.pollIntervalMs = config.pollIntervalMs ?? (parseInt(process.env.RUNNER_POLL_INTERVAL_MS || "", 10) || 2000);
    this.portManager = config.portManager || defaultPortManager;
    this.pipeline = config.pipeline || new BuildPipeline({ portManager: this.portManager });
    this.services = config.services || new RunnerServices({ portManager: this.portManager });
    this.traffic = config.traffic || getDefaultTrafficStats();
    this.proxyAuth = config.proxyAuth || resolveProxyAuthMode();
    this.hostIngress = config.hostIngress || resolveHostIngressMode();
    this.ingressRateLimiter = new IngressRateLimiter(config.ingressRatePerMinute ?? resolveIngressRatePerMinute());
    this.loadPersistedIngressTable();
    this.tunnelDriver = config.tunnelDriver || createTunnelDriver(config.tunnelConfig || {
      ingressUrl: `http://${this.host === "0.0.0.0" ? "127.0.0.1" : this.host}:${this.port}`,
    });
  }

  /**
   * Timing-safe HMAC SHA-256 verification of the canonical request string
   * `${ts}.${nonce}.${METHOD}.${path}.${body}` (must match `signRequest()` in the control plane's
   * runner-driver.ts). `path` is the request pathname; for GET routes `body` is the job id.
   * Dual-accept: a signature under the current, next or previous secret verifies
   * (rotation; next/previous are verify-only). Pure check: it does not consume
   * the nonce (see `verifySignedRequest`).
   */
  public verifySignature(
    method: string,
    pathname: string,
    body: string,
    signatureHeader: string | undefined,
    timestampHeader: string | undefined,
    nonce: string | undefined
  ): boolean {
    return (
      verifyCanonicalSignatureAny(this.secretEntries, {
        method,
        pathname,
        body,
        signature: signatureHeader,
        timestamp: timestampHeader,
        nonce,
      }) !== null
    );
  }

  /**
   * Bearer / `x-runner-secret` verification against every accepted slot.
   * Returns only the matched slot and its fingerprint, never the secret.
   * (No daemon route authenticates this way today — signed routes stay
   * HMAC-only, so a bearer value cannot bypass nonce replay protection; this
   * is the shared check for any bearer-authenticated caller.)
   */
  public verifyRunnerSecretHeaders(headers: {
    authorization?: string | string[] | undefined;
    xRunnerSecret?: string | string[] | undefined;
  }): { slot: RunnerSecretSlot; fingerprint: string } | null {
    const matched = verifyRunnerSecretHeaders(this.secretEntries, headers);
    return matched ? { slot: matched.slot, fingerprint: secretFingerprint(matched.secret) } : null;
  }

  /** Verifies a signed request and consumes its nonce, so any replay (any method) gets 401. */
  private verifySignedRequest(
    method: string,
    pathname: string,
    body: string,
    signature: string | undefined,
    timestamp: string | undefined,
    nonce: string | undefined
  ): boolean {
    return this.verifySignedRequestSlot(method, pathname, body, signature, timestamp, nonce) !== null;
  }

  /** Like `verifySignedRequest`, but reports which secret slot matched (for /api/auth/verify-key). */
  private verifySignedRequestSlot(
    method: string,
    pathname: string,
    body: string,
    signature: string | undefined,
    timestamp: string | undefined,
    nonce: string | undefined
  ): RunnerSecretEntry | null {
    return verifyAndConsumeAny(this.secretEntries, this.nonces, { method, pathname, body, signature, timestamp, nonce });
  }

  /** Header-signed request (`X-Syncbay-Signature` / `-Timestamp` / `-Nonce`), single-use. */
  private verifySignedHeaders(req: http.IncomingMessage, method: string, pathname: string, body: string): boolean {
    return this.verifySignedRequest(
      method,
      pathname,
      body,
      req.headers["x-syncbay-signature"] as string | undefined,
      req.headers["x-syncbay-timestamp"] as string | undefined,
      req.headers["x-syncbay-nonce"] as string | undefined
    );
  }

  /** Verifies a header-signed POST and rejects a replay. */
  private verifySignedPost(req: http.IncomingMessage, pathname: string, body: string): boolean {
    return this.verifySignedHeaders(req, "POST", pathname, body);
  }

  /**
   * Starts the daemon HTTP server and optional queue poller loop.
   */
  public async start(): Promise<number> {
    return new Promise((resolve, reject) => {
      this.server = http.createServer((req, res) => {
        // A handler failure must never take the daemon (and /health) down with it.
        req.on("error", () => undefined);
        res.on("error", () => undefined);
        this.handleRequest(req, res).catch((err: any) => {
          const status = err instanceof RequestBodyError ? err.statusCode : 500;
          if (status >= 500) console.error(`[runner-daemon] request failed: ${err?.message || err}`);
          if (!res.headersSent && !res.writableEnded) {
            // Body errors leave unread request bytes on the socket: answer first,
            // then close, or the client sees ECONNRESET instead of the 413/408.
            const closeAfter = err instanceof RequestBodyError;
            res.writeHead(status, {
              "Content-Type": "application/json",
              ...(closeAfter ? { Connection: "close" } : {}),
            });
            res.end(JSON.stringify({ error: status >= 500 ? "Internal runner error" : err.message }), () => {
              if (closeAfter) req.socket.destroy();
            });
          } else if (!res.writableEnded) {
            res.destroy();
          }
        });
      });
      // Slow-loris / hung-socket budgets. /health is answered before any body read,
      // so these only bound clients that never finish sending a request; long-lived
      // SSE log streams and proxied responses are not cut by them.
      // Caddy (the only client of this port in production) pools upstream
      // connections for 90 s; keep ours open longer so it never reuses a
      // socket we already closed — that race is a connection reset, which
      // browsers show as a page that "couldn't load" (see proxy budgets above).
      this.server.headersTimeout = 130_000;
      this.server.requestTimeout = 300_000;
      this.server.keepAliveTimeout = 125_000;

      this.server.on("error", (err) => {
        if (!this.isShuttingDown) reject(err);
      });

      this.server.listen(this.port, this.host, () => {
        const addr = this.server?.address();
        const actualPort = typeof addr === "object" && addr ? addr.port : this.port;
        console.log(`[runner-daemon] Listening on http://${this.host}:${actualPort}`);
        if (this.proxyAuth === "off") {
          console.warn(
            "[runner-daemon] WARNING: RUNNER_PROXY_AUTH=off — proxied app traffic (x-target-port) is NOT authenticated. " +
              "Anyone who can reach this runner can bypass the Syncbay edge (WAF, rate limits, paused services). " +
              "Use only as a temporary escape hatch for a control plane that does not sign x-syncbay-proxy-auth yet."
          );
        }
        this.adoption = this.pipeline
          .adoptRunningContainers()
          .then(async (n) => {
            if (n > 0) console.log(`[runner-daemon] Re-adopted ${n} app container(s)`);
            await this.restoreIngressFromPersistedJobs();
          })
          .catch(() => undefined);
        void ensureBuildx();
        void prewarmBaseImages(new DefaultPipelineExecutor()).catch(() => undefined);

        // Launch edge tunnel driver
        this.tunnelDriver.start().then(() => {
          console.log(`[runner-daemon] Tunnel driver active (${this.tunnelDriver.driverType}: ${this.tunnelDriver.getStatus()})`);
        }).catch((err: any) => {
          console.warn(`[runner-daemon] Tunnel driver warning: ${err.message}`);
        });

        this.startCronTicker();
        if (this.queueMode) {
          console.log(`[runner-daemon] Starting queue poller loop (interval: ${this.pollIntervalMs}ms)`);
          this.startQueuePoller();
        }

        resolve(actualPort);
      });
    });
  }

  /**
   * Per-minute control-plane cron caller: GET /api/cron/tick (recovery sweep,
   * health monitor, always-on wake) authenticated with the runner secret.
   * The runner is always on, unlike a Vercel Hobby cron (daily only) — this is
   * what guarantees a handed-off deployment is resumed within a minute.
   * Disable with RUNNER_CRON_TICK=false; target from SYNCBAY_API_URL.
   */
  private startCronTicker(): void {
    if ((process.env.RUNNER_CRON_TICK || "").toLowerCase() === "false") return;
    const apiUrl = (process.env.SYNCBAY_API_URL || "").replace(/\/$/, "");
    if (!apiUrl || /127\.0\.0\.1|localhost/.test(apiUrl)) return;
    const tick = () => {
      fetch(`${apiUrl}/api/cron/tick`, {
        headers: { Authorization: `Bearer ${this.webhookSecret}` },
        signal: AbortSignal.timeout(280_000),
      }).catch((err: any) => console.warn(`[runner-daemon] cron tick failed: ${err?.message || err}`));
    };
    const first = setTimeout(tick, 15_000);
    first.unref?.();
    this.cronTimer = setInterval(tick, 60_000);
    this.cronTimer.unref?.();
    console.log(`[runner-daemon] Cron ticker active: GET ${apiUrl}/api/cron/tick every 60s`);
  }

  /**
   * Graceful shutdown of the daemon.
   */
  public async stop(): Promise<void> {
    this.isShuttingDown = true;
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.cronTimer) {
      clearInterval(this.cronTimer);
      this.cronTimer = null;
    }
    await this.pullConsumer?.stop();

    this.services.shutdown();

    if (this.tunnelDriver) {
      await this.tunnelDriver.stop().catch(() => {});
    }

    // Close all open SSE connections
    for (const job of this.jobs.values()) {
      for (const client of job.sseClients) {
        try {
          client.end();
        } catch {}
      }
      job.sseClients.clear();
    }

    return new Promise((resolve) => {
      if (this.server) {
        this.server.close(() => resolve());
      } else {
        resolve();
      }
    });
  }

  private cachedUpdateStatus(): ReturnType<typeof readUpdateStatus> {
    const now = Date.now();
    if (!this.updateStatusCache || now - this.updateStatusCache.at > 5_000) {
      this.updateStatusCache = { at: now, value: readUpdateStatus() };
    }
    return this.updateStatusCache.value;
  }

  /**
   * Main HTTP request router.
   */
  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    const pathname = url.pathname;
    const method = (req.method || "GET").toUpperCase();

    // CORS & Common Headers
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Syncbay-Signature, X-Syncbay-Timestamp, X-Syncbay-Nonce");

    // A request carrying x-target-port (or ?__sb_port=) is application traffic (edge proxy,
    // control-plane health probe, cron): handled before the daemon's own routes, so `/health`
    // reaches the app, not the daemon. It must be signed for that port and target a live app.
    // This includes OPTIONS: a customer's CORS preflight belongs to their app, and answering
    // it here (the old behaviour) broke cross-origin calls to deployed services.
    const requestHost = normalizeIngressHost(req.headers.host);
    // Direct host ingress wins over visitor-supplied x-target-port/__sb_port:
    // tenant DNS points at this host's Caddy, which forwards with the visitor
    // Host intact, and routing is by exact Host only (spoofed port selectors
    // are stripped in proxyRequest). The signed-port path below is for the
    // control plane, whose Host is the runner domain, never a tenant host.
    // Tenant-host requests must NEVER fall through to the daemon API
    // (/health would leak host state, /api/* is control-plane only).
    if (this.hostIngress === "on" && isTenantIngressHost(requestHost)) {
      return this.handleDirectIngress(req, res, requestHost, pathname);
    }

    const rawTarget = req.headers["x-target-port"] ?? url.searchParams.get("__sb_port") ?? undefined;
    if (rawTarget !== undefined) {
      return this.handleProxiedRequest(req, res, rawTarget);
    }

    // Caddy on-demand TLS ask: loopback Host only (Caddy calls
    // http://127.0.0.1:8080/internal/tls-ask?domain=…); a visitor reaching
    // this path through Caddy carries a tenant Host and gets the tenant
    // branch below, never the ask answer.
    if (pathname === "/internal/tls-ask" && method === "GET" && (requestHost === "127.0.0.1" || requestHost === "localhost" || requestHost === "[::1]")) {
      const domain = normalizeIngressHost(url.searchParams.get("domain") || undefined);
      const allowed = this.hostIngress === "on" && tlsAskAllowed(domain, this.hostTable);
      res.writeHead(allowed ? 200 : 403, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify({ domain, allowed }));
      return;
    }


    if (method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    // Health Check Endpoint — answered before any body read and without touching
    // build state beyond counters, so it stays responsive while builds run.
    if ((pathname === "/health" || pathname === "/health/live" || pathname === "/health/ready") && (method === "GET" || method === "HEAD")) {
      // Liveness: daemon answers regardless of build load (never restart a
      // busy-but-alive runner). Readiness: can accept a new build now.
      if (pathname === "/health/live") {
        res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
        res.end(method === "HEAD" ? undefined : JSON.stringify({ status: "ok", live: true, version: RUNNER_VERSION }));
        return;
      }
      if (pathname === "/health/ready") {
        const resources = hostResources({ heapCapMb: buildMemoryMb(), concurrency: buildConcurrencySnapshot() });
        const ready = resources.ramFreeMb >= 128 && resources.concurrency.active < Math.max(1, resources.concurrency.limit);
        res.writeHead(ready ? 200 : 503, { "Content-Type": "application/json", "Cache-Control": "no-store", "Retry-After": ready ? "0" : "15" });
        res.end(method === "HEAD" ? undefined : JSON.stringify({ status: ready ? "ok" : "saturated", ready, resources }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      // HEAD probes (uptime monitors, load balancers) get headers only; this
      // used to fall through to a 404, reading as "runner down".
      if (method === "HEAD") {
        res.end();
        return;
      }
      res.end(
        JSON.stringify({
          status: "ok",
          version: RUNNER_VERSION,
          startedAt: new Date(Date.now() - process.uptime() * 1000).toISOString(),
          uptime: process.uptime(),
          activeJobs: Array.from(this.jobs.values()).filter((j) => j.status === "BUILDING").length,
          resources: hostResources({ heapCapMb: buildMemoryMb(), concurrency: buildConcurrencySnapshot() }),
          allocatedPorts: this.portManager.getAllocatedPorts(),
          toolchain: getToolchainStatus(),
          update: this.cachedUpdateStatus(),
          tunnel: {
            driver: this.tunnelDriver.driverType,
            status: this.tunnelDriver.getStatus(),
          },
          ingress: {
            mode: this.hostIngress,
            routes: this.hostTable.size,
            snapshotVersion: this.hostTable.snapshotVersion,
          },
        })
      );
      return;
    }

    // Tunnel Status Endpoint
    if (pathname === "/api/tunnel/status" && method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          driver: this.tunnelDriver.driverType,
          status: this.tunnelDriver.getStatus(),
          stats: this.tunnelDriver.getStats(),
        })
      );
      return;
    }

    // Read full request body
    const body = await this.readBody(req);

    // POST /api/auth/verify-key: rotation probe. HMAC-signed like every other
    // daemon route (canonical POST + pathname + raw body, single-use nonce);
    // answers which accepted slot the caller's secret is, by fingerprint only.
    // The secret itself is never returned, and an unsigned/wrong-key probe
    // learns nothing beyond 401.
    if (pathname === "/api/auth/verify-key" && method === "POST") {
      const matched = this.verifySignedRequestSlot(
        "POST",
        pathname,
        body,
        req.headers["x-syncbay-signature"] as string | undefined,
        req.headers["x-syncbay-timestamp"] as string | undefined,
        req.headers["x-syncbay-nonce"] as string | undefined
      );
      if (!matched) {
        res.writeHead(401, { "Content-Type": "application/json", "Cache-Control": "no-store" });
        res.end(JSON.stringify({ ok: false, error: "Unauthorized: Invalid or missing HMAC signature" }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify({ ok: true, slot: matched.slot, fingerprint: secretFingerprint(matched.secret) }));
      return;
    }

    // Managed databases & web terminals (runner/src/services.ts)
    if (await this.services.handle(req, res, pathname, body, (p, s, t) => this.verifySignedRequest(method, pathname, p, s, t, req.headers["x-syncbay-nonce"] as string | undefined))) {
      return;
    }

    // Resource metrics: GET /api/metrics/:containerId (runner/src/metrics.ts)
    if (await handleMetricsRequest(req, res, pathname, (p, s, t) => this.verifySignedRequest(method, pathname, p, s, t, req.headers["x-syncbay-nonce"] as string | undefined))) return;

    // Traffic counters: POST /api/traffic/drain (runner/src/traffic.ts)
    if (handleTrafficRequest(req, res, pathname, body, this.traffic, (p, s, t) => this.verifySignedRequest(method, pathname, p, s, t, req.headers["x-syncbay-nonce"] as string | undefined), this.trafficIdentity)) return;

    // POST /api/ingress/routes: control-plane signed full-table snapshot for
    // direct host ingress (runner/src/host-ingress.ts). Same canonical HMAC +
    // single-use nonce as every daemon route; stale versions are rejected.
    if (pathname === "/api/ingress/routes" && method === "POST") {
      if (!this.verifySignedPost(req, pathname, body)) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Unauthorized: Invalid HMAC signature" }));
        return;
      }
      let parsed: unknown = null;
      try { parsed = JSON.parse(body); } catch { /* handled below */ }
      const snapshot = parseIngressSnapshot(parsed);
      if (!snapshot) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Invalid ingress snapshot" }));
        return;
      }
      if (!this.hostTable.applySnapshot(snapshot)) {
        res.writeHead(409, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Stale ingress snapshot", snapshotVersion: this.hostTable.snapshotVersion }));
        return;
      }
      this.persistIngressTable();
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify({ ok: true, routes: this.hostTable.size, snapshotVersion: snapshot.version }));
      return;
    }

    // POST /api/builds: Dispatch new build
    if (pathname === "/api/builds" && method === "POST") {
      await this.handleDispatchBuild(req, res, body);
      return;
    }

    // GET /api/builds/:jobId: Check status
    const buildMatch = pathname.match(/^\/api\/builds\/([^\/]+)$/);
    if (buildMatch && method === "GET") {
      const jobId = decodeURIComponent(buildMatch[1]);
      // Header-only: query-string credentials are accepted solely on the SSE log route.
      const isAuthed = this.verifySignedHeaders(req, "GET", pathname, jobId);

      if (!isAuthed) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Unauthorized: Invalid or missing HMAC signature" }));
        return;
      }

      const sinceRaw = Number(url.searchParams.get("since"));
      this.handleGetBuild(jobId, res, Number.isFinite(sinceRaw) && sinceRaw > 0 ? Math.floor(sinceRaw) : 0);
      return;
    }

    // GET /api/builds/:jobId/logs: Get or stream logs
    const logsMatch = pathname.match(/^\/api\/builds\/([^\/]+)\/logs$/);
    if (logsMatch && method === "GET") {
      const jobId = decodeURIComponent(logsMatch[1]);
      const headerSig = req.headers["x-syncbay-signature"] as string | undefined;
      // EventSource cannot set headers, so an SSE request may carry `sig`/`ts`/`nonce` in the
      // query string. The signature is still bound to GET + this exact pathname + job id, and
      // the nonce is single-use like every other signed request.
      const isEventStream = String(req.headers["accept"] || "").includes("text/event-stream");
      const useQuery = !headerSig && isEventStream;
      const signature = useQuery ? url.searchParams.get("sig") || undefined : headerSig;
      const timestamp = useQuery
        ? url.searchParams.get("ts") || undefined
        : (req.headers["x-syncbay-timestamp"] as string | undefined);
      const nonce = useQuery
        ? url.searchParams.get("nonce") || undefined
        : (req.headers["x-syncbay-nonce"] as string | undefined);

      const isAuthed = this.verifySignedRequest("GET", pathname, jobId, signature, timestamp, nonce);

      if (!isAuthed) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Unauthorized: Invalid or missing HMAC signature" }));
        return;
      }

      this.handleStreamLogs(jobId, req, res);
      return;
    }

    // POST /api/containers/:containerId/stop: Stop running container
    const stopMatch = pathname.match(/^\/api\/containers\/([^\/]+)\/stop$/);
    if (stopMatch && method === "POST") {
      await this.handleStopContainer(req, res, decodeURIComponent(stopMatch[1]), pathname, body);
      return;
    }

    // POST /api/containers/:containerId/restart: stop + start the same image/process
    const restartMatch = pathname.match(/^\/api\/containers\/([^\/]+)\/restart$/);
    if (restartMatch && method === "POST") {
      if (!this.verifySignedPost(req, pathname, body)) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Unauthorized: Invalid HMAC signature" }));
        return;
      }
      const result = await this.restartInstance(decodeURIComponent(restartMatch[1]));
      res.writeHead(result.restarted ? 200 : 409, { "Content-Type": "application/json" });
      res.end(JSON.stringify(result));
      return;
    }

    // 404 Not Found fallback. There is no implicit proxying: app traffic must name its target
    // port (x-target-port) and be signed for it, see handleProxiedRequest().
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Route not found", path: pathname }));
  }

  /** True when `port` is a running app instance of this runner (not a database, not the daemon). */
  public isLiveAppPort(port: number): boolean {
    const address = this.server?.address();
    const daemonPort = typeof address === "object" && address ? address.port : this.port;
    if (port === daemonPort || this.services.isDatabasePort(port)) return false;
    return this.pipeline.isLiveAppPort(port);
  }

  /**
   * Proxied app traffic: 401 unless `x-syncbay-proxy-auth` is valid for the target port
   * (runner/src/proxy-auth.ts; skipped with RUNNER_PROXY_AUTH=off), 404 `unknown_target` unless
   * the port is a live app instance. Neither answer touches the port.
   */
  private async handleProxiedRequest(req: http.IncomingMessage, res: http.ServerResponse, rawTarget: unknown): Promise<void> {
    const port = parseTargetPort(rawTarget);
    if (
      this.proxyAuth === "required" &&
      (port === null || !verifyProxyAuthAny(this.secretEntries, port, req.headers[PROXY_AUTH_HEADER]))
    ) {
      req.resume();
      res.writeHead(401, { "Content-Type": "application/json", "x-syncbay-proxy": "unauthorized" });
      res.end(JSON.stringify({ error: "unauthorized", message: "Proxied requests must carry a valid x-syncbay-proxy-auth for the target port" }));
      return;
    }
    if (port !== null && !this.isLiveAppPort(port)) await this.adoption;
    if (port === null || !this.isLiveAppPort(port)) {
      req.resume();
      res.writeHead(404, { "Content-Type": "application/json", "x-syncbay-proxy": "unknown_target" });
      res.end(JSON.stringify({ error: "unknown_target" }));
      return;
    }
    return this.proxyRequest(req, res, port, await this.readBody(req, MAX_PROXY_BODY_BYTES));
  }

  private proxyRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    targetPort: number,
    body: string,
    direct?: { host: string; clientIp: string; pathname: string }
  ): void {
    const method = (req.method || "GET").toUpperCase();
    const headers = stripHopByHopHeaders(req.headers);
    if (direct) {
      // Visitor-supplied routing/forwarding claims never reach the app;
      // forwarding identity is re-derived at this hop (Caddy is the only
      // client of this loopback port, so its appended XFF hop is the peer).
      for (const name of DIRECT_INGRESS_STRIP_HEADERS) delete headers[name];
      headers["x-forwarded-host"] = direct.host;
      headers["x-forwarded-proto"] = "https";
      headers["x-forwarded-for"] = direct.clientIp;
      headers["x-real-ip"] = direct.clientIp;
      headers["x-pathname"] = direct.pathname;
    }
    // Pin upstream content negotiation to gzip/identity (see
    // normalizeAcceptEncoding): br/zstd bodies are dropped by the Vercel
    // rewrite hop in front of this runner.
    headers["accept-encoding"] = normalizeAcceptEncoding(req.headers["accept-encoding"]);
    // remove headers that might cause issues
    delete headers["host"];
    delete headers["x-target-port"];
    delete headers[PROXY_AUTH_HEADER];
    // Runner credentials / signing material must never reach a customer app,
    // even if a control plane sends them on a proxied request.
    delete headers["x-runner-secret"];
    delete headers["x-syncbay-signature"];
    delete headers["x-syncbay-timestamp"];
    delete headers["x-syncbay-nonce"];
    // Internal routing metadata, not app input: the upstream URL/port would
    // otherwise be visible to (and reflectable by) customer code.
    delete headers["x-syncbay-port"];
    delete headers["x-syncbay-upstream"];
    // The body is buffered, so its length is known exactly; a forwarded
    // content-length from the edge can disagree after decompression and hang
    // or truncate the upstream request.
    if (body) headers["content-length"] = String(Buffer.byteLength(body));
    else if (method === "GET" || method === "HEAD") delete headers["content-length"];
    else headers["content-length"] = "0";
    // Never hand Syncbay session cookies to a customer app (they are scoped to .syncbay.app).
    const cookie = String(headers["cookie"] || "")
      .split(";")
      .map((part) => part.trim())
      .filter((part) => part && !/^(?:__Secure-|__Host-)?(?:next-auth\.|authjs\.)|^sb_staff/i.test(part.split("=")[0].trim()))
      .join("; ");
    if (cookie) headers["cookie"] = cookie;
    else delete headers["cookie"];
    const traffic = this.traffic.track(targetPort, Buffer.byteLength(body || ""), this.trafficIdentity);

    let attempt = 0;
    let clientGone = false;
    let activeReq: http.ClientRequest | null = null;
    // Client went away: stop pulling from the app and stop retrying. (res, not
    // req: req "close" also fires once the request body has been fully read.)
    res.on("close", () => {
      clientGone = true;
      if (!res.writableEnded) activeReq?.destroy();
    });
    res.on("error", () => {
      clientGone = true;
      activeReq?.destroy();
    });

    const fail = (err: Error) => {
      traffic.failed();
      if (clientGone || res.writableEnded) return;
      if (res.headersSent) {
        // Mid-body failure: the status line is already with the client, so the
        // only honest answer is to cut the connection. The previous code called
        // writeHead again here, which throws ERR_HTTP_HEADERS_SENT inside the
        // error handler and took the whole daemon (every customer site) down.
        res.destroy(err);
        return;
      }
      // Browsers get a page that retries on its own (the health monitor restarts crashed apps);
      // API clients keep the JSON error. 503 rather than 502 so CDNs pass the page through.
      if (String(req.headers["accept"] || "").includes("text/html")) {
        res.writeHead(503, {
          "Content-Type": "text/html; charset=utf-8",
          "Retry-After": "15",
          "Cache-Control": "no-store",
          "x-syncbay-proxy": "upstream_error",
        });
        res.end(method === "HEAD" ? undefined : APP_UNAVAILABLE_PAGE);
        return;
      }
      res.writeHead(502, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        "x-syncbay-proxy": "upstream_error",
      });
      res.end(method === "HEAD" ? undefined : JSON.stringify({ error: "Bad Gateway", message: err.message, targetPort }));
    };

    const runAttempt = () => {
      if (clientGone) return;
      const proxyReq = http.request(
        {
          hostname: "127.0.0.1",
          port: targetPort,
          // Never forward ?__sb_port/__sb_host: the app must see only the
          // public URL, or its redirects (Next RSC canonicalisation) leak
          // the internal port back to the browser. See stripInternalProxyParams.
          path: stripInternalProxyParams(
            direct ? `${tenantUpstreamPathname(direct.pathname)}${new URL(req.url || "/", "http://ingress").search}` : req.url || "/"
          ),
          method,
          headers,
          agent: proxyAgent,
        },
        (proxyRes) => {
          clearTimeout(upstreamTimer);
          traffic.response(proxyRes.statusCode || 500);
          proxyRes.on("data", (chunk: Buffer) => traffic.bytesOut(chunk.length));
          // A reset mid-body must not crash the daemon (unhandled "error") or
          // hang the client: cut the downstream connection so the browser
          // retries instead of waiting on a truncated page forever.
          proxyRes.on("error", (err) => {
            if (!res.writableEnded) res.destroy(err);
          });
          proxyRes.on("aborted", () => {
            if (!res.writableEnded) res.destroy(new Error("upstream aborted the response"));
          });
          if (!res.headersSent && !clientGone) {
            const responseHeaders = stripHopByHopHeaders(proxyRes.headers);
            // Redirects must not leak internal params or the app's loopback
            // address/port to the browser (see sanitizeProxyLocation).
            const location = responseHeaders["location"];
            if (typeof location === "string") responseHeaders["location"] = sanitizeProxyLocation(location, targetPort);
            res.writeHead(proxyRes.statusCode || 500, responseHeaders);
          }
          proxyRes.pipe(res, { end: true });
        }
      );
      activeReq = proxyReq;

      // Bound the wait for upstream response headers (a hung app must not pile up
      // sockets on the daemon); streaming bodies after headers are not cut.
      const upstreamTimer = setTimeout(() => {
        const err = new Error(`upstream did not respond within ${PROXY_UPSTREAM_HEADER_TIMEOUT_MS / 1000}s`) as NodeJS.ErrnoException;
        err.code = "SYNCBAY_UPSTREAM_TIMEOUT";
        proxyReq.destroy(err);
      }, PROXY_UPSTREAM_HEADER_TIMEOUT_MS);
      upstreamTimer.unref?.();

      proxyReq.on("error", (err: NodeJS.ErrnoException) => {
        clearTimeout(upstreamTimer);
        // Replay only when nothing reached the client, the method is idempotent,
        // and the failure is connection-level (stale pooled socket, app
        // restarting). This is the intermittent "page couldn't load" case: the
        // same URL succeeds on a fresh connection a moment later.
        const retryable =
          !clientGone &&
          !res.headersSent &&
          IDEMPOTENT_METHODS.has(method) &&
          attempt < PROXY_IDEMPOTENT_RETRIES &&
          (RETRYABLE_PROXY_ERRORS.has(err.code || "") || /socket hang up/i.test(err.message));
        if (retryable) {
          const delay = PROXY_RETRY_DELAYS_MS[Math.min(attempt, PROXY_RETRY_DELAYS_MS.length - 1)];
          attempt++;
          setTimeout(runAttempt, delay).unref?.();
          return;
        }
        fail(err);
      });

      if (body) proxyReq.write(body);
      proxyReq.end();
    };

    runAttempt();
  }

  /**
   * Reads a request body with a size cap and a deadline. The previous version never
   * rejected: a client that disconnected mid-body leaked the socket and the handler
   * promise forever, and an endless body could OOM the daemon (taking /health with it).
   */
  private async readBody(req: http.IncomingMessage, maxBytes = MAX_API_BODY_BYTES): Promise<string> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let total = 0;
      let settled = false;
      const timer = setTimeout(() => {
        settle(() => reject(new RequestBodyError("Request body read timed out", 408)));
        req.pause();
      }, BODY_READ_TIMEOUT_MS);
      timer.unref?.();
      const settle = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn();
      };
      let oversized = false;
      req.on("data", (chunk: Buffer) => {
        total += chunk.length;
        if (total > maxBytes) {
          // Drain and discard the rest instead of rejecting mid-upload: the
          // error handler answers 413 and destroys the socket, and closing
          // with unread received bytes sends RST, which can discard the 413
          // in the client's buffer (intermittent ECONNRESET / "fetch failed"
          // in the oversized-body test). Memory stays bounded (chunks are
          // dropped) and the timer above bounds the drain; a body far over
          // the cap still rejects immediately.
          if (!oversized) {
            oversized = true;
            chunks.length = 0;
          }
          if (total > maxBytes * 2) {
            settle(() => reject(new RequestBodyError(`Request body exceeds ${maxBytes} bytes`, 413)));
            req.pause();
          }
          return;
        }
        chunks.push(Buffer.from(chunk));
      });
      req.on("end", () =>
        settle(() =>
          oversized
            ? reject(new RequestBodyError(`Request body exceeds ${maxBytes} bytes`, 413))
            : resolve(Buffer.concat(chunks).toString("utf8"))
        )
      );
      req.on("error", (err) => settle(() => reject(err)));
      req.on("aborted", () => settle(() => reject(new RequestBodyError("Request aborted by client", 400))));
    });
  }

  private async handleDispatchBuild(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    body: string
  ): Promise<void> {
    console.log(`[runner-daemon] Received POST /api/builds webhook! Body size: ${Number(body.length)}`); // codeql[js/log-injection] numeric length only

    // Verify HMAC Authentication (canonical POST signature, single use)
    if (!this.verifySignedPost(req, "/api/builds", body)) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Unauthorized: Invalid or missing HMAC signature" }));
      return;
    }

    let params: any;
    try {
      params = JSON.parse(body);
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Invalid JSON body" }));
      return;
    }

    const { job: jobState } = this.startJob(params);
    const jobId = jobState.jobId;

    // Return 202 Accepted with stream URL
    res.writeHead(202, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        jobId,
        status: "BUILDING",
        streamUrl: `/api/builds/${jobId}/logs`,
      })
    );
  }

  /** Registers a build job and runs its pipeline in the background (HTTP dispatch and pull consumer). */
  public startJob(params: any): { job: JobState; done: Promise<void> } {
    const jobId = params.jobId || params.buildId || params.deploymentId || "job_" + crypto.randomUUID();

    // Idempotent dispatch: load-balanced failover may re-POST the same jobId
    // when a response was lost. Never run the same build twice on this host.
    const existing = this.jobs.get(jobId);
    if (existing && (existing.status === "BUILDING" || existing.status === "ACTIVE")) {
      return { job: existing, done: Promise.resolve() };
    }

    // Register Job in memory
    const jobState: JobState = {
      jobId,
      status: "BUILDING",
      logs: [`[runner] Build job ${jobId} accepted by runner daemon`],
      startedAt: new Date().toISOString(),
      lastProgressAt: new Date().toISOString(),
      deploymentId: params.deploymentId,
      serviceId: params.serviceId,
      sseClients: new Set(),
    };
    this.jobs.set(jobId, jobState);
    if (params.deploymentId && params.deploymentId !== jobId) {
      this.jobs.set(params.deploymentId, jobState);
    }
    this.saveJobToDisk(jobId, jobState);
    if (params.deploymentId && params.deploymentId !== jobId) {
      this.saveJobToDisk(params.deploymentId, jobState);
    }

    const abort = new AbortController();
    this.jobAbort.set(jobId, abort);
    if (params.deploymentId) this.jobAbort.set(params.deploymentId, abort);
    return { job: jobState, done: this.runJobPipeline(jobId, { ...params, jobId }, abort.signal) };
  }

  /** Job records live in the state volume first so they survive daemon recreates/resizes. */
  private jobDirs(): string[] {
    const stateDir = (process.env.RUNNER_STATE_DIR || "").trim();
    return [
      ...(stateDir ? [path.join(stateDir, "jobs")] : []),
      path.resolve(process.cwd(), ".runner_logs"),
      path.resolve(process.cwd(), "..", ".runner_logs"),
      path.resolve(process.cwd(), ".runner_workspace", "logs"),
    ];
  }

  private getLogFilePath(jobId: string): string {
    for (const dir of this.jobDirs()) {
      try {
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        return path.join(dir, `${jobId}.json`);
      } catch {}
    }
    return path.join(process.cwd(), `${jobId}.json`);
  }

  private saveJobToDisk(jobId: string, job: JobState): void {
    try {
      const filePath = this.getLogFilePath(jobId);
      const data = {
        jobId: job.jobId,
        status: job.status,
        containerId: job.containerId,
        assignedPort: job.assignedPort,
        strategy: job.strategy,
        stack: job.stack,
        startedAt: job.startedAt,
        lastProgressAt: job.lastProgressAt,
        completedAt: job.completedAt,
        error: job.error,
        exitCode: job.exitCode,
        hostnames: job.hostnames || [],
        // Bounded: stringifying an unbounded log synchronously on the daemon's event
        // loop is exactly what would stall /health during a verbose build.
        logs: job.logs.slice(-MAX_PERSISTED_LOG_LINES),
      };
      fs.writeFileSync(filePath, JSON.stringify(data), { encoding: "utf8", mode: 0o600 }); // codeql[js/http-to-file-access] runner state dir, bounded job record
    } catch {}
  }

  private loadJobFromDisk(jobId: string): JobState | null {
    try {
      const candidates = this.jobDirs().map((dir) => path.join(dir, `${jobId}.json`));
      for (const p of candidates) {
        if (fs.existsSync(p)) {
          const raw = fs.readFileSync(p, "utf8");
          const data = JSON.parse(raw);
          const state: JobState = {
            jobId: data.jobId || jobId,
            status: data.status || "ACTIVE",
            containerId: data.containerId,
            assignedPort: data.assignedPort,
            strategy: data.strategy,
            stack: data.stack,
            startedAt: data.startedAt || new Date().toISOString(),
            lastProgressAt: data.lastProgressAt,
            completedAt: data.completedAt,
            error: data.error,
            exitCode: typeof data.exitCode === "number" ? data.exitCode : undefined,
            hostnames: Array.isArray(data.hostnames) ? data.hostnames.filter((h: unknown) => typeof h === "string") : [],
            logs: data.logs || [],
            sseClients: new Set(),
          };
          // A job persisted as BUILDING/QUEUED whose pipeline is not running in
          // this daemon (restart/redeploy mid-build) will never finish: fail it
          // terminally instead of answering BUILDING forever (stuck DEPLOYING).
          if (state.status === "BUILDING" || state.status === "QUEUED") {
            state.status = "FAILED";
            state.error = "Runner restarted during the build; redeploy to retry";
            state.exitCode = 1;
            state.completedAt = new Date().toISOString();
            state.logs.push("[runner] Runner restarted during the build; marking job FAILED");
            this.saveJobToDisk(jobId, state);
          }
          this.jobs.set(jobId, state);
          return state;
        }
      }
    } catch {}
    return null;
  }

  private async runJobPipeline(jobId: string, params: any, signal?: AbortSignal): Promise<void> {
    const job = this.jobs.get(jobId);
    if (!job) return;

    let logCounter = 0;
    let lastSaveAt = 0;
    const log = (msg: string) => {
      job.logs.push(msg.length > MAX_LOG_LINE_CHARS ? `${msg.slice(0, MAX_LOG_LINE_CHARS)}…[truncated]` : msg);
      if (job.logs.length > MAX_JOB_LOG_LINES) {
        const dropped = job.logs.length - MAX_JOB_LOG_LINES;
        job.logs.splice(0, dropped);
        job.logLinesDropped = (job.logLinesDropped ?? 0) + dropped;
      }
      job.lastProgressAt = new Date().toISOString();
      logCounter++;
      // At most one synchronous save per 2 s (or 200 lines): persistence is a
      // restart-recovery aid, not worth blocking the event loop (and /health).
      const now = Date.now();
      if (logCounter % 200 === 0 || now - lastSaveAt >= 2_000) {
        lastSaveAt = now;
        this.saveJobToDisk(jobId, job);
        if (params.deploymentId && params.deploymentId !== jobId) {
          this.saveJobToDisk(params.deploymentId, job);
        }
      }
      // Stream to active SSE clients
      for (const client of job.sseClients) {
        try {
          client.write(`data: ${JSON.stringify({ message: msg, timestamp: new Date().toISOString() })}\n\n`);
        } catch {}
      }
    };

    try {
      const result: PipelineResult = await this.pipeline.execute({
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
        prebuiltImage: typeof params.prebuiltImage === "string" ? params.prebuiltImage : undefined,
        prebuiltTarball: params.prebuiltTarball && typeof params.prebuiltTarball === "object" ? params.prebuiltTarball : undefined,
        replicas: typeof params.replicas === "number" ? params.replicas : undefined,
        targetPort: params.targetPort || params.port || 3000,
        healthCheckPath: sanitizeHealthPath(params.healthCheckPath),
        instanceType: typeof params.instanceType === "string" ? params.instanceType : undefined,
        tierEnforcement: params.tierEnforcement === "log" || params.tierEnforcement === "enforce" ? params.tierEnforcement : "off",
        tierGrandfathered: params.tierGrandfathered !== false,
        cleanBuild: params.cleanBuild,
        environmentVariables: params.environmentVariables,
        volumes: sanitizeVolumes(params.volumes),
        databaseIds: Array.isArray(params.databaseIds) ? params.databaseIds.filter((id: unknown) => typeof id === "string") : undefined,
        rewriteEnv: (env, runtime, opts) => this.services.rewriteEnv(env, runtime, opts),
        onLog: log,
        signal,
      });

      job.completedAt = new Date().toISOString();
      job.exitCode = result.exitCode;
      if (signal?.aborted) {
        job.status = "CANCELLED";
        job.error = "Cancelled (superseded by a newer deployment)";
        if (result.containerId) await this.pipeline.stopContainer(result.containerId).catch(() => null);
        log(`[runner] Job ${jobId} cancelled (superseded)`);
      } else if (result.success) {
        job.status = "ACTIVE";
        job.containerId = result.containerId;
        job.assignedPort = result.assignedPort;
        job.replicaPorts = result.replicaPorts;
        job.containerPort = result.containerPort;
        job.strategy = result.strategy;
        job.stack = result.stack;
        job.simulated = Boolean(result.simulated);
        log(`[runner] Job ${jobId} succeeded. Container: ${result.containerId}, Port: ${result.assignedPort}`);
        if (result.assignedPort) {
          await this.registerEdgeRoute(params, result.assignedPort, log);
          await this.addTunnelIngress(job, params, result.assignedPort, log);
        }
      } else {
        job.status = "FAILED";
        job.error = result.error;
        log(`[runner] Job ${jobId} failed (exit code ${result.exitCode}): ${result.error}`);
      }
    } catch (err: any) {
      job.status = signal?.aborted ? "CANCELLED" : "FAILED";
      job.error = signal?.aborted ? "Cancelled (superseded by a newer deployment)" : err.message;
      job.exitCode = 1;
      job.completedAt = new Date().toISOString();
      log(`[runner] Pipeline error: ${err.message}`);
    } finally {
      this.jobAbort.delete(jobId);
      if (params.deploymentId) this.jobAbort.delete(params.deploymentId);
      this.saveJobToDisk(jobId, job);
      if (params.deploymentId && params.deploymentId !== jobId) {
        this.saveJobToDisk(params.deploymentId, job);
      }
      // Send termination event to SSE streams
      for (const client of job.sseClients) {
        try {
          client.write(`event: done\ndata: ${JSON.stringify({ status: job.status })}\n\n`);
          client.end();
        } catch {}
      }
      job.sseClients.clear();
    }
  }

  private handleGetBuild(jobId: string, res: http.ServerResponse, sinceLogCount = 0): void {
    const job = this.jobs.get(jobId) || this.loadJobFromDisk(jobId);
    if (!job) {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: `Job ${jobId} not found` }));
      return;
    }

    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        jobId: job.jobId,
        status: job.status,
        containerId: job.containerId,
        assignedPort: job.assignedPort,
        port: job.assignedPort,
        startedAt: job.startedAt,
        lastProgressAt: job.lastProgressAt,
        completedAt: job.completedAt,
        error: job.error,
        errorMessage: job.error,
        exitCode: job.exitCode,
        simulated: Boolean(job.simulated),
        metadata: { simulated: Boolean(job.simulated), ...(job.containerPort ? { containerPort: job.containerPort } : {}), ...(job.strategy ? { strategy: job.strategy } : {}), ...(job.stack ? { stack: job.stack } : {}), ...(job.replicaPorts?.length ? { replicaPorts: job.replicaPorts } : {}) },
        // Only lines after the caller's offset; totalLogs lets it advance.
        totalLogs: (job.logLinesDropped ?? 0) + job.logs.length,
        logs: job.logs.slice(Math.max(0, sinceLogCount - (job.logLinesDropped ?? 0))),
      })
    );
  }

  private handleStreamLogs(jobId: string, req: http.IncomingMessage, res: http.ServerResponse): void {
    const job = this.jobs.get(jobId) || this.loadJobFromDisk(jobId);
    if (!job) {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: `Job ${jobId} not found` }));
      return;
    }

    const accept = req.headers["accept"] || "";
    if (accept.includes("text/event-stream")) {
      // Set SSE headers
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        "Connection": "keep-alive",
      });

      // Send existing backlog
      for (const line of job.logs) {
        res.write(`data: ${JSON.stringify({ message: line, timestamp: new Date().toISOString() })}\n\n`);
      }

      // If job is already finished, complete stream
      if (job.status !== "BUILDING" && job.status !== "QUEUED") {
        res.write(`event: done\ndata: ${JSON.stringify({ status: job.status })}\n\n`);
        res.end();
        return;
      }

      // Subscribe client to future log lines
      job.sseClients.add(res);
      req.on("close", () => {
        job.sseClients.delete(res);
      });
    } else {
      // Return JSON array of logs
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ logs: job.logs }));
    }
  }

  private async handleStopContainer(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    containerId: string,
    pathname: string,
    body: string
  ): Promise<void> {
    if (!this.verifySignedPost(req, pathname, body)) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Unauthorized: Invalid HMAC signature" }));
      return;
    }

    const result = await this.stopInstance(containerId);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ containerId, ...result, message: "Container stop signaled" }));
  }

  /** Stops an instance, frees its port and drops its tunnel ingress (HTTP route and pull consumer). */
  public async stopInstance(containerId: string): Promise<{ stopped: boolean; releasedPort?: number }> {
    // Stop container or process via pipeline (it releases the port it recorded)
    const res = await this.pipeline.stopContainer(containerId).catch(() => null);
    this.portManager.releaseJobPort(containerId);

    // Mark job cancelled if found; abort a build still running under this id
    // (superseded deployment) so it frees the build slot immediately.
    this.jobAbort.get(containerId)?.abort();
    for (const job of this.jobs.values()) {
      if (job.containerId === containerId || job.jobId === containerId || job.deploymentId === containerId) {
        if (job.status === "BUILDING" || job.status === "QUEUED") {
          job.status = "CANCELLED";
          job.error = "Cancelled (superseded by a newer deployment)";
          job.completedAt = new Date().toISOString();
          this.saveJobToDisk(job.jobId, job);
        }
      }
    }

    await this.removeTunnelIngress(containerId);
    return { stopped: Boolean(res?.stopped), releasedPort: res?.releasedPort };
  }

  /**
   * Restarts an instance via the pipeline's launch spec and moves the job record and tunnel
   * ingress to the new instance id / port.
   */
  public async restartInstance(
    containerId: string
  ): Promise<{ restarted: boolean; containerId: string; port?: number; error?: string }> {
    const job = Array.from(this.jobs.values()).find((j) => j.containerId === containerId);
    const log = (msg: string) => {
      if (job) job.logs.push(msg);
    };
    const result = await this.pipeline.restartContainer(containerId, log);
    if (result.restarted) {
      if (job) {
        job.containerId = result.containerId;
        job.assignedPort = result.port;
        job.status = "ACTIVE";
        this.saveJobToDisk(job.jobId, job);
      }
      let changed = false;
      for (const [host, r] of this.ingressRoutes) {
        if (r.containerId === containerId) {
          this.ingressRoutes.set(host, { ...r, containerId: result.containerId, port: result.port ?? r.port });
          changed = true;
        }
      }
      // A stopped job's ingress was removed; restore it for its hostnames.
      for (const host of job?.hostnames || []) {
        if (!this.ingressRoutes.has(host.toLowerCase()) && result.port) {
          this.ingressRoutes.set(host.toLowerCase(), { port: result.port, jobId: job!.jobId, containerId: result.containerId });
          changed = true;
        }
      }
      if (changed) {
        for (const [host, r] of this.ingressRoutes) {
          if (r.containerId === result.containerId) {
            this.hostTable.setLocal({ hostname: host, port: r.port, status: "ACTIVE" });
          }
        }
        this.persistIngressTable();
        await this.syncTunnelIngress();
      }
    }
    return result;
  }

  /** `RUNNER_QUEUE_MODE=pull`: claim jobs from the control plane instead of waiting for webhooks. */
  private startQueuePoller(): void {
    const apiUrl = process.env.SYNCBAY_API_URL;
    if (!apiUrl) {
      console.warn("[runner-daemon] RUNNER_QUEUE_MODE=pull needs SYNCBAY_API_URL; pull consumer not started");
      return;
    }
    this.pullConsumer = new JobPullConsumer({
      apiUrl,
      // Outbound signing is always the current secret, never next/previous.
      secret: this.webhookSecret,
      runnerId: process.env.RUNNER_ID,
      pollIntervalMs: this.pollIntervalMs,
      daemon: this,
    });
    this.pullConsumer.start();
  }

  private resolveRouteHostnames(params: any): string[] {
    const hostnames: string[] = [];
    if (params.hostname) hostnames.push(params.hostname);
    if (params.subdomain) hostnames.push(`${params.subdomain}.syncbay.app`);
    if (params.serviceName) {
      hostnames.push(`${params.serviceName}.syncbay.app`);
      hostnames.push(`${params.serviceName}.localhost`);
    }
    if (Array.isArray(params.domains)) {
      for (const d of params.domains) {
        if (typeof d === "string") hostnames.push(d);
        else if (d?.hostname) hostnames.push(d.hostname);
      }
    }

    const uniqueHosts = Array.from(new Set(hostnames.filter((h) => /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i.test(h)))); // codeql[js/file-access-to-http] hostname-validated route registration to operator-configured control plane
    if (uniqueHosts.length === 0 && params.jobId) {
      uniqueHosts.push(`${params.jobId}.syncbay.app`);
    }
    return uniqueHosts;
  }

  /** Publishes the current ingress table (hostname → 127.0.0.1:port) to the tunnel driver. */
  private async syncTunnelIngress(log?: (msg: string) => void): Promise<void> {
    if (!this.tunnelDriver.updateIngress) return;
    const routes = Array.from(this.ingressRoutes, ([hostname, r]) => ({ hostname, port: r.port }));
    try {
      const applied = await this.tunnelDriver.updateIngress(routes);
      if (applied) log?.(`[runner-tunnel] Applied ${routes.length} tunnel ingress rule(s)`);
    } catch (err: any) {
      (log || console.warn)(`[runner-tunnel] Tunnel ingress update failed: ${err.message}`);
    }
  }

  /** Post-deploy hook: maps the job's public hostnames to http://127.0.0.1:<port> in the tunnel. */
  private async addTunnelIngress(job: JobState, params: any, port: number, log: (msg: string) => void): Promise<void> {
    const hosts = this.resolveRouteHostnames(params).filter((h) => !h.endsWith(".localhost") && isValidIngressHostname(h));
    job.hostnames = hosts;
    for (const h of hosts) {
      this.ingressRoutes.set(h.toLowerCase(), { port, jobId: job.jobId, containerId: job.containerId });
      this.hostTable.setLocal({ hostname: h.toLowerCase(), port, status: "ACTIVE", ...(job.serviceId ? { serviceId: job.serviceId } : {}) });
    }
    this.persistIngressTable();
    // Persist hostnames with the job so a daemon restart/resize can rebuild
    // the ingress + edge registry without a redeploy.
    this.saveJobToDisk(job.jobId, job);
    await this.syncTunnelIngress(log);
  }

  /** Post-stop hook: drops every ingress rule that pointed at the stopped container/job. */
  private async removeTunnelIngress(containerId: string): Promise<void> {
    let removed = false;
    const removedHosts = new Set<string>();
    for (const [host, r] of this.ingressRoutes) {
      if (r.containerId === containerId || r.jobId === containerId) {
        this.ingressRoutes.delete(host);
        removedHosts.add(host);
        removed = true;
      }
    }
    if (removedHosts.size > 0) {
      this.hostTable.removeWhere((route) => removedHosts.has(route.hostname));
      this.persistIngressTable();
    }
    if (removed) await this.syncTunnelIngress();
  }

  /**
   * Rebuilds tunnel ingress + edge routes from persisted ACTIVE jobs whose
   * containers were re-adopted after a daemon restart/host resize. Without
   * this the registry was process-memory only and every service answered
   * "Service not found" until manually redeployed.
   */
  private async restoreIngressFromPersistedJobs(): Promise<void> {
    const seen = new Set<string>();
    let restored = 0;
    for (const dir of this.jobDirs()) {
      let files: string[] = [];
      try { files = fs.readdirSync(dir).filter((f) => f.endsWith(".json")); } catch { continue; }
      for (const file of files) {
        const jobId = file.slice(0, -5);
        if (seen.has(jobId)) continue;
        seen.add(jobId);
        const inMemory = this.jobs.get(jobId);
        const job = inMemory || this.loadJobFromDisk(jobId);
        if (!job || job.status !== "ACTIVE" || !job.assignedPort || !job.hostnames?.length || !this.isLiveAppPort(job.assignedPort)) {
          // A persisted job whose container did not survive must not squat in
          // the jobs map: startJob's idempotent-dispatch check would return
          // it as ACTIVE and never run the redeploy.
          if (!inMemory && job) this.jobs.delete(jobId);
          continue;
        }
        for (const host of job.hostnames) {
          if (isValidIngressHostname(host)) {
            this.ingressRoutes.set(host.toLowerCase(), { port: job.assignedPort, jobId: job.jobId, containerId: job.containerId });
            this.hostTable.setLocal({ hostname: host.toLowerCase(), port: job.assignedPort, status: "ACTIVE", ...(job.serviceId ? { serviceId: job.serviceId } : {}) });
          }
        }
        this.persistIngressTable();
        await this.registerEdgeRoute({ domains: job.hostnames }, job.assignedPort, () => undefined).catch(() => undefined);
        restored++;
      }
    }
    if (restored > 0) {
      console.log(`[runner-daemon] Restored ingress/edge routes for ${restored} persisted job(s)`);
      await this.syncTunnelIngress();
    }
  }

  /** Direct-ingress route table snapshot (ops/tests). */
  public getHostIngressRoutes() {
    return this.hostTable.list();
  }

  private ingressTablePath(): string | null {
    const stateDir = (process.env.RUNNER_STATE_DIR || "").trim();
    return stateDir ? path.join(stateDir, "ingress-routes.json") : null;
  }

  /** Reloads the persisted table so tenant sites survive daemon restart and control-plane outages. */
  private loadPersistedIngressTable(): void {
    const file = this.ingressTablePath();
    if (!file) return;
    try {
      const table = HostIngressTable.fromJSON(JSON.parse(fs.readFileSync(file, "utf8")));
      if (table) this.hostTable = table;
    } catch {
      /* first boot / unreadable state: local deploy routes rebuild the table */
    }
  }

  private persistIngressTable(): void {
    const file = this.ingressTablePath();
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.hostTable.toJSON()), "utf8");
      fs.renameSync(tmp, file);
    } catch (err: any) {
      console.warn(`[runner-daemon] ingress table persist failed: ${err?.message || err}`);
    }
  }

  /**
   * Tenant traffic that arrived directly at this host's Caddy (no Vercel hop,
   * no signed x-target-port): exact Host → table → live app port. Unknown
   * host 404, non-ACTIVE 503, platform-only paths 503 (control plane owns
   * them), per-(host, IP) rate floor 429. Signed-port requests never reach
   * here, so this cannot be used to reach an arbitrary port.
   */
  private async handleDirectIngress(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    host: string,
    pathname: string
  ): Promise<void> {
    // Tenant responses carry the app's own CORS policy, not the daemon API's.
    res.removeHeader("Access-Control-Allow-Origin");
    res.removeHeader("Access-Control-Allow-Methods");
    res.removeHeader("Access-Control-Allow-Headers");
    const wantsHtml = String(req.headers["accept"] || "").includes("text/html");
    const deny = (status: number, error: string, message: string) => {
      req.resume();
      if (wantsHtml) {
        res.writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "x-syncbay-ingress": error });
        res.end(
          `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
            `<title>${status} · Syncbay</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:system-ui,sans-serif;background:#0b0d12;color:#e6e8ee}` +
            `main{max-width:32rem;padding:2rem;text-align:center}p{color:#9aa3b2;line-height:1.5}</style></head>` +
            `<body><main><h1>${status}</h1><p>${message}</p></main></body></html>`
        );
      } else {
        res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", "x-syncbay-ingress": error });
        res.end(JSON.stringify({ error, message, host }));
      }
    };

    if (isPlatformOnlyPath(pathname)) {
      return deny(503, "platform_path", "This path is served by the Syncbay control plane, which is temporarily unavailable.");
    }
    let route = this.hostTable.get(host);
    if (!route) {
      await this.adoption;
      route = this.hostTable.get(host);
    }
    if (!route) return deny(404, "unknown_host", `No Syncbay service is deployed at ${host}.`);
    if (route.status !== "ACTIVE") {
      return deny(503, "service_unavailable", `The service at ${host} is currently ${route.status.toLowerCase()}.`);
    }
    const clientIp = directIngressClientIp(req.headers["x-forwarded-for"], req.socket.remoteAddress);
    if (!this.ingressRateLimiter.allow(`${host}|${clientIp}`)) {
      req.resume();
      res.writeHead(429, { "Content-Type": "application/json", "Cache-Control": "no-store", "Retry-After": "60", "x-syncbay-ingress": "rate_limited" });
      res.end(JSON.stringify({ error: "rate_limited", message: "Too many requests", host }));
      return;
    }
    // Replica pick mirrors the edge: deterministic host+path hash keeps a
    // client's page and its /api/* calls on one replica.
    const ports = (route.ports?.length ? route.ports : [route.port]).filter((port) => this.isLiveAppPort(port));
    if (ports.length === 0) {
      await this.adoption;
    }
    const livePorts = (route.ports?.length ? route.ports : [route.port]).filter((port) => this.isLiveAppPort(port));
    if (livePorts.length === 0) {
      return deny(503, "upstream_unavailable", `The service at ${host} is restarting. Try again shortly.`);
    }
    let hash = 0;
    const key = `${host}${pathname}`;
    for (let i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
    const targetPort = livePorts[hash % livePorts.length];
    return this.proxyRequest(req, res, targetPort, await this.readBody(req, MAX_PROXY_BODY_BYTES), {
      host,
      clientIp,
      pathname,
    });
  }

  public getIngressRoutes(): Array<{ hostname: string; port: number }> {
    return Array.from(this.ingressRoutes, ([hostname, r]) => ({ hostname, port: r.port }));
  }

  private async registerEdgeRoute(params: any, assignedPort: number, log: (msg: string) => void): Promise<void> {
    const uniqueHosts = this.resolveRouteHostnames(params);

    log(`[runner-edge] Registering ${uniqueHosts.length} edge route(s) for port ${assignedPort}...`);

    // 1. In-process global Edge Service Registry if available
    const globalReg = (globalThis as any).__syncbay_edge_registry;
    if (globalReg && typeof globalReg.registerServiceRoute === "function") {
      for (const h of uniqueHosts) {
        globalReg.registerServiceRoute(h, assignedPort, "ACTIVE", `http://127.0.0.1:${assignedPort}`);
      }
    }

    // 2. Control Plane HTTP API endpoint
    const apiUrl = process.env.SYNCBAY_API_URL || "http://127.0.0.1:3000";
    // Outbound bearer is always the current secret, never next/previous.
    const reqHeaders: Record<string, string> = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${this.webhookSecret}`,
    };

    for (const h of uniqueHosts) {
      try {
        await fetch(`${apiUrl.replace(/\/$/, "")}/api/v1/services/edge-register`, {
          method: "POST",
          headers: reqHeaders,
          body: JSON.stringify({
            hostname: h,
            targetPort: assignedPort,
            status: "ACTIVE",
            upstreamUrl: `http://127.0.0.1:${assignedPort}`,
          }),
          signal: AbortSignal.timeout(1500),
        }).catch(() => null);
      } catch {}
    }
  }

  public getJob(jobId: string): JobState | undefined {
    return this.jobs.get(jobId);
  }
}

// ─── CLI EXECUTION ENTRYPOINT ────────────────────────────────────────────────

const isDirectRun = process.argv[1] && (process.argv[1].endsWith("index.js") || process.argv[1].endsWith("index.ts"));

if (isDirectRun) {
  const daemon = new RunnerDaemon();
  daemon.start().catch((err) => {
    console.error("[runner-daemon] Fatal startup error:", err);
    process.exit(1);
  });

  const handleSignal = async () => {
    console.log("[runner-daemon] Shutting down...");
    await daemon.stop();
    process.exit(0);
  };

  process.on("SIGINT", handleSignal);
  process.on("SIGTERM", handleSignal);
}
