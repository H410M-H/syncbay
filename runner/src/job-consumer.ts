/**
 * Pull-mode queue consumer (`RUNNER_QUEUE_MODE=pull`).
 *
 * For runners the control plane cannot reach (no tunnel / behind NAT): the runner claims work
 * from the control plane's `DeploymentJob` queue and reports back.
 *  - `POST {SYNCBAY_API_URL}/api/v1/runner/jobs/claim`        body `{ runnerId }` → 200 `{ job }` | 204
 *  - `POST {SYNCBAY_API_URL}/api/v1/runner/jobs/:id/events`   body `{ runnerId, logs?, status?, result? }`
 * Both are signed exactly like control plane → runner requests: HMAC-SHA256 over
 * `${ts}.${nonce}.POST.${pathname}.${body}` in `X-Syncbay-Signature` / `-Timestamp` / `-Nonce`
 * (a fresh 16-byte nonce per request; the control plane accepts each nonce once).
 * Events double as the lease heartbeat; the response says when the job was cancelled.
 */

import * as crypto from "node:crypto";
import * as os from "node:os";

interface ConsumerJobState {
  jobId: string;
  status: string;
  logs: string[];
  containerId?: string;
  assignedPort?: number;
  containerPort?: number;
  error?: string;
  exitCode?: number;
  simulated?: boolean;
}

export interface PullDaemon {
  startJob(params: any): { job: ConsumerJobState; done: Promise<void> };
  stopInstance(containerId: string): Promise<{ stopped: boolean; releasedPort?: number }>;
  restartInstance(containerId: string): Promise<{ restarted: boolean; containerId: string; port?: number; error?: string }>;
}

export interface JobPullConsumerOptions {
  apiUrl: string;
  secret: string;
  daemon: PullDaemon;
  runnerId?: string;
  pollIntervalMs?: number;
  /** Max interval between lease heartbeats while a job runs (default 15 s). */
  heartbeatMs?: number;
  /** How often new log lines are flushed (default 1 s). */
  flushMs?: number;
  fetchFn?: typeof fetch;
}

interface ClaimedJob {
  id: string;
  kind: "deploy" | "stop" | "restart";
  deploymentId?: string | null;
  payload?: Record<string, any> | null;
  targetContainerId?: string | null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Equal-jitter exponential backoff: base*2^attempt capped, random in [delay/2, delay]. */
export function consumerBackoffDelay(attempt: number, baseMs = 1000, capMs = 15_000, random: () => number = Math.random): number {
  const exp = Math.min(capMs, baseMs * 2 ** Math.max(0, attempt));
  return Math.round(exp / 2 + random() * (exp / 2));
}

/** Claim/report failures retrying cannot fix (bad HMAC / unknown runner). */
export function isTerminalConsumerStatus(status: number): boolean {
  return status === 400 || status === 401 || status === 403 || status === 404 || status === 422;
}

/** Max log lines per events report, so one flush is a bounded payload. */
export const MAX_REPORT_LOG_LINES = 500;

/** Races body readers against the request deadline (headers alone are not enough). */
function boundConsumerBody<T extends Response>(response: T, controller: AbortController, deadlineAt: number): T {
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
  deadline.catch(() => undefined);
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

export class JobPullConsumer {
  public readonly runnerId: string;
  private readonly apiUrl: string;
  private readonly secret: string;
  private readonly daemon: PullDaemon;
  private readonly pollIntervalMs: number;
  private readonly heartbeatMs: number;
  private readonly flushMs: number;
  private readonly fetchFn: typeof fetch;
  private running = false;
  private loop: Promise<void> | null = null;
  private lastPollOkAtValue = 0;
  private terminalErrorValue: string | null = null;

  /** Last time a claim poll succeeded (job or 204); 0 if never. */
  public get lastPollOkAt(): number {
    return this.lastPollOkAtValue;
  }

  /** Set when the consumer stopped itself on a terminal (auth/config) error. */
  public get terminalError(): string | null {
    return this.terminalErrorValue;
  }

  constructor(opts: JobPullConsumerOptions) {
    this.apiUrl = opts.apiUrl.replace(/\/+$/, "");
    this.secret = opts.secret;
    this.daemon = opts.daemon;
    this.runnerId = opts.runnerId || process.env.RUNNER_ID || os.hostname();
    this.pollIntervalMs = opts.pollIntervalMs ?? 2000;
    this.heartbeatMs = opts.heartbeatMs ?? 15000;
    this.flushMs = opts.flushMs ?? 1000;
    this.fetchFn = opts.fetchFn ?? globalThis.fetch;
  }

  public start(): void {
    if (this.running) return;
    this.running = true;
    console.log(`[runner-pull] Consumer ${this.runnerId} polling ${this.apiUrl} every ${this.pollIntervalMs}ms`);
    this.loop = (async () => {
      let consecutiveFailures = 0;
      while (this.running) {
        let worked = false;
        try {
          worked = await this.tick();
          consecutiveFailures = 0;
        } catch (err: any) {
          if (err?.terminal) {
            // Auth/config errors cannot heal by retrying: stop instead of
            // hammering the control plane every poll interval forever.
            this.terminalErrorValue = String(err.message || err);
            console.error(`[runner-pull] Terminal claim error, stopping consumer: ${this.terminalErrorValue}`);
            this.running = false;
            break;
          }
          consecutiveFailures += 1;
          console.warn(`[runner-pull] ${err?.message || err}`);
        }
        if (!worked && this.running) {
          // Back off with jitter on failures; idle polling stays at the
          // configured interval so new work is picked up promptly.
          await sleep(consecutiveFailures ? consumerBackoffDelay(consecutiveFailures - 1, this.pollIntervalMs) : this.pollIntervalMs);
        }
      }
    })();
  }

  public async stop(): Promise<void> {
    this.running = false;
    await this.loop?.catch(() => null);
    this.loop = null;
  }

  /** Claims and fully processes at most one job. Returns true when a job was processed. */
  public async tick(): Promise<boolean> {
    const job = await this.claim();
    if (!job) return false;
    if (job.kind === "stop" || job.kind === "restart") {
      await this.runControlJob(job);
    } else {
      await this.runDeployJob(job);
    }
    return true;
  }

  private async post(pathname: string, payload: Record<string, unknown>): Promise<Response> {
    const url = `${this.apiUrl}${pathname}`;
    const signedPath = new URL(url).pathname;
    const body = JSON.stringify(payload);
    const ts = Date.now().toString();
    const nonce = crypto.randomBytes(16).toString("hex");
    const sig = crypto.createHmac("sha256", this.secret).update(`${ts}.${nonce}.POST.${signedPath}.${body}`).digest("hex");
    // Timeout aligned with the heartbeat/lease: a heartbeat report is due
    // every heartbeatMs (15 s) against a 60 s runner lease, so one request
    // (headers AND body) must finish well inside that — 3 report attempts
    // plus jittered backoff stay under the lease. The old flat 15 s equalled
    // the heartbeat interval and did not cover the body at all.
    const timeoutMs = Math.min(10_000, Math.max(1000, this.heartbeatMs - 5000));
    const controller = new AbortController();
    const deadlineAt = Date.now() + timeoutMs;
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await this.fetchFn(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Syncbay-Signature": `sha256=${sig}`,
          "X-Syncbay-Timestamp": ts,
          "X-Syncbay-Nonce": nonce,
        },
        body,
        signal: controller.signal,
      });
      return boundConsumerBody(response, controller, deadlineAt);
    } finally {
      clearTimeout(timer);
    }
  }

  private async claim(): Promise<ClaimedJob | null> {
    const res = await this.post("/api/v1/runner/jobs/claim", {
      runnerId: this.runnerId,
      load1: os.loadavg()[0],
      ramFreeMb: Math.round(os.freemem() / 1048576),
      activeJobs: 0,
    });
    if (res.status === 204) {
      this.lastPollOkAtValue = Date.now();
      return null;
    }
    if (!res.ok) {
      const err: any = new Error(`claim failed (HTTP ${res.status})`);
      err.terminal = isTerminalConsumerStatus(res.status);
      throw err;
    }
    const data = (await res.json().catch(() => ({}))) as { job?: ClaimedJob };
    this.lastPollOkAtValue = Date.now();
    return data.job ?? null;
  }

  /**
   * Sends a progress report. Returns the parsed response, null when the lease
   * is gone / the error is terminal, or { failed: true } when transient
   * retries ran out (caller must not advance its log offset past lines the
   * control plane may never have received).
   */
  private async report(jobId: string, event: Record<string, unknown>): Promise<{ cancelled?: boolean; failed?: boolean } | null> {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await this.post(`/api/v1/runner/jobs/${encodeURIComponent(jobId)}/events`, {
          runnerId: this.runnerId,
          ...event,
        });
        if (res.status === 409 || isTerminalConsumerStatus(res.status)) return null;
        if (res.ok) return (await res.json().catch(() => ({}))) as { cancelled?: boolean };
      } catch {
        // retry below
      }
      if (attempt < 2) await sleep(consumerBackoffDelay(attempt, 500, 4000));
    }
    return { failed: true };
  }

  private async runControlJob(job: ClaimedJob): Promise<void> {
    const target = job.targetContainerId || "";
    if (job.kind === "stop") {
      const res = await this.daemon.stopInstance(target);
      await this.report(job.id, {
        status: "SUCCEEDED",
        result: { containerId: target, stopped: res.stopped, releasedPort: res.releasedPort },
      });
      return;
    }
    const res = await this.daemon.restartInstance(target);
    await this.report(job.id, {
      status: res.restarted ? "SUCCEEDED" : "FAILED",
      result: { containerId: res.containerId, port: res.port, restarted: res.restarted, previousContainerId: target, error: res.error },
    });
  }

  private async runDeployJob(job: ClaimedJob): Promise<void> {
    const params = { ...(job.payload || {}), deploymentId: job.deploymentId ?? job.payload?.deploymentId };
    const { job: state, done } = this.daemon.startJob(params);
    let sent = 0;
    let lastReport = Date.now();
    let finished = false;
    let cancelled = false;
    void done.finally(() => {
      finished = true;
    });

    while (!finished && !cancelled) {
      await Promise.race([done, sleep(this.flushMs)]);
      // Resume offset: job logs are a bounded ring buffer; if it trimmed past
      // our offset, slice(sent) would stay empty forever and new lines would
      // never be reported. Realign to the buffer end.
      if (sent > state.logs.length) sent = state.logs.length;
      const lines = state.logs.slice(sent, sent + MAX_REPORT_LOG_LINES);
      if (finished) break;
      if (lines.length === 0 && Date.now() - lastReport < this.heartbeatMs) continue;
      const res = await this.report(job.id, { logs: lines, ...(lines.length ? { dedupeKey: `${job.id}:${sent}` } : {}) });
      if (res === null || res.cancelled) {
        cancelled = true;
      } else if (!res.failed) {
        // Advance only on a delivered report; on transient failure the same
        // bounded chunk is retried next flush instead of being dropped.
        sent += lines.length;
        lastReport = Date.now();
      }
    }

    if (cancelled) {
      await done.catch(() => null);
      if (state.containerId) await this.daemon.stopInstance(state.containerId).catch(() => null);
      console.log(`[runner-pull] Job ${job.id} was cancelled or its lease was lost; instance stopped`);
      return;
    }

    const ok = state.status === "ACTIVE";
    if (sent > state.logs.length) sent = state.logs.length;
    // Flush any bounded remainder before the terminal report.
    while (state.logs.length - sent > MAX_REPORT_LOG_LINES) {
      const chunk = state.logs.slice(sent, sent + MAX_REPORT_LOG_LINES);
      const flushed = await this.report(job.id, { logs: chunk, dedupeKey: `${job.id}:${sent}` });
      if (flushed === null || flushed.cancelled || flushed.failed) break;
      sent += chunk.length;
    }
    const res = await this.report(job.id, {
      logs: state.logs.slice(sent, sent + MAX_REPORT_LOG_LINES),
      status: ok ? "SUCCEEDED" : "FAILED",
      result: {
        runnerJobId: state.jobId,
        containerId: state.containerId,
        port: state.assignedPort,
        exitCode: state.exitCode ?? (ok ? 0 : 1),
        error: state.error,
        simulated: Boolean(state.simulated),
        ...(state.containerPort ? { containerPort: state.containerPort } : {}),
      },
    });
    // Cancelled while finishing: do not leave an orphaned instance running.
    if ((res === null || res.cancelled) && state.containerId) {
      await this.daemon.stopInstance(state.containerId).catch(() => null);
    }
  }
}
