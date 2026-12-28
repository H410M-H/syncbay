/**
 * Deployment recovery sweep.
 *
 * 1. **Stuck timeout** (`failStuckDeployments`): a deployment still BUILDING/DEPLOYING
 *    (or QUEUED) with no log/heartbeat progress for `DEPLOY_STUCK_TIMEOUT_MS`
 *    (default 10 min), or in flight longer than `DEPLOY_MAX_DURATION_MS` (default
 *    30 min) however chatty it is, is marked FAILED with a clear `errorMessage`.
 *    The previous ACTIVE deployment of the service is left untouched and its edge
 *    route is restored; with no live version the route shows the FAILED splash.
 *    This runs first, so a stuck deployment is never resumed forever, and it also
 *    runs opportunistically (throttled) from deployment status/list reads via
 *    `maybeFailStuckDeployments()` — recovery must not depend on the cron alone,
 *    because a control plane without a working cron (e.g. Vercel with no cron
 *    configured) otherwise leaves deployments DEPLOYING indefinitely.
 * 2. Pull-mode runner leases that expired (runner died / lost network) are requeued,
 *    or the deployment fails once `maxAttempts` is reached.
 * 3. Deployments still QUEUED/BUILDING/DEPLOYING whose orchestrator lease lapsed (the
 *    serverless function died or handed off after its poll budget) are resumed: status
 *    polling restarts against the runner job already building it (`options.resume`), or
 *    the deployment is re-run when it never reached a runner.
 * 4. Legacy in-flight deployments without a job row (created before the queue existed)
 *    are failed after `legacyStaleMs`.
 *
 * Team B's cron calls `recoverStaleDeployments()` (all four steps).
 */

import { db } from "@/lib/db";
import { executeDeployment, type TriggerOptions } from "./engine";
import { orchestratorLeaseMs } from "./job-queue";
import { registerServiceRouteAsync } from "@/lib/edge/service-registry";
import { resolveServiceHostnames } from "@/lib/domains/service-hosts";
import { logEventBus } from "@/lib/telemetry/event-bus";
import { redactSecrets } from "@/lib/telemetry/redact";

type Client = any;

export interface RecoveryOptions {
  client?: Client;
  now?: Date;
  /** Max deployments resumed per sweep (default 5). */
  limit?: number;
  /** Untouched jobs younger than this are left to their original invocation (default 60 s). */
  graceMs?: number;
  /** In-flight deployments without a job row older than this are failed (default 30 min). */
  legacyStaleMs?: number;
  /** No log/heartbeat progress for this long ⇒ stuck (default `DEPLOY_STUCK_TIMEOUT_MS`, 10 min). */
  stuckMs?: number;
  /** In flight longer than this ⇒ stuck however much progress it reports (default `DEPLOY_MAX_DURATION_MS`, 30 min). */
  maxDurationMs?: number;
  /** Poll budget for resumed deployments; the cron passes one that fits inside its own time limit. */
  pollBudgetMs?: number;
  /** Injection point for tests; defaults to `executeDeployment`. */
  execute?: typeof executeDeployment;
}

export interface RecoveryReport {
  requeued: string[];
  resumed: string[];
  rerun: string[];
  failed: string[];
  /** Subset of `failed` that the stuck timeout (step 1) failed. */
  timedOut: string[];
  /** Older duplicate in-flight deployments superseded by the newest per service. */
  superseded: string[];
  errors: Array<{ deploymentId: string; message: string }>;
}

const IN_FLIGHT = ["QUEUED", "BUILDING", "DEPLOYING"];

const envMs = (name: string, fallback: number) => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};
/** No-progress budget before an in-flight deployment is failed as stuck (default 10 min). */
export const deployStuckTimeoutMs = () => envMs("DEPLOY_STUCK_TIMEOUT_MS", 10 * 60_000);
/** Hard cap on total in-flight time, progress or not (default 30 min). */
export const deployMaxDurationMs = () => envMs("DEPLOY_MAX_DURATION_MS", 30 * 60_000);

interface FailableDeployment {
  id: string;
  buildId?: string | null;
  serviceId?: string | null;
  createdAt?: Date | string | null;
}

/**
 * Points the service's edge routes at its surviving live version, or at the FAILED
 * splash when nothing is live. Never throws: route bookkeeping must not undo the
 * FAILED marking, and the DB resolver (`resolveServiceRouteFromDb`) derives the same
 * answer from deployment rows on the next cache miss.
 */
async function restoreRoutesAfterFailure(client: Client, deployment: FailableDeployment): Promise<void> {
  if (!deployment.serviceId || typeof client.service?.findUnique !== "function") return;
  try {
    const service = await client.service.findUnique({
      where: { id: deployment.serviceId },
      include: { domains: true, environment: true },
    });
    if (!service) return;
    const hosts = resolveServiceHostnames(service);
    const live =
      typeof client.deployment?.findFirst === "function"
        ? await client.deployment.findFirst({
            where: { serviceId: deployment.serviceId, status: "ACTIVE", id: { not: deployment.id }, assignedPort: { not: null } },
            orderBy: { createdAt: "desc" },
            select: { assignedPort: true, runnerDriver: true, cfContainerId: true },
          })
        : null;
    if (!live?.assignedPort && typeof client.deployment?.findFirst === "function") {
      // Nothing live, but a newer deployment is still in flight: it owns the
      // splash; flashing FAILED over it would misreport a healthy deploy.
      const newerInFlight = await client.deployment
        .findFirst({
          where: {
            serviceId: deployment.serviceId,
            status: { in: IN_FLIGHT },
            id: { not: deployment.id },
            ...(deployment.createdAt ? { createdAt: { gt: new Date(deployment.createdAt) } } : {}),
          },
          select: { id: true },
        })
        .catch(() => null);
      if (newerInFlight) return;
    }
    for (const host of hosts) {
      if (live?.assignedPort) {
        const isLocal =
          live.runnerDriver === "local" || Boolean(live.cfContainerId?.startsWith("proc_") && !process.env.RUNNER_URL);
        await registerServiceRouteAsync(host, live.assignedPort, "ACTIVE", `http://127.0.0.1:${live.assignedPort}`, isLocal);
      } else {
        await registerServiceRouteAsync(host, undefined, "FAILED");
      }
    }
  } catch (err: any) {
    console.warn(`[recovery] route restore failed for deployment ${deployment.id}: ${err?.message}`);
  }
}

/**
 * Marks an in-flight deployment FAILED (race-safe: a deployment that reached a
 * terminal state first is left alone), with the reason persisted on the deployment
 * itself — not only on its job — plus build/job bookkeeping and route restore.
 * Returns true when this call performed the transition.
 */
async function failDeployment(
  client: Client,
  deployment: FailableDeployment,
  message: string,
  now: Date
): Promise<boolean> {
  const errorMessage = redactSecrets(message).slice(0, 4000);
  let transitioned = false;
  if (typeof client.deployment?.updateMany === "function") {
    const res = await client.deployment
      .updateMany({
        where: { id: deployment.id, status: { in: IN_FLIGHT } },
        data: { status: "FAILED", completedAt: now, errorMessage },
      })
      .catch(() => null);
    transitioned = Boolean(res && res.count > 0);
    if (!transitioned) return false;
  } else {
    await client.deployment
      .update({ where: { id: deployment.id }, data: { status: "FAILED", completedAt: now, errorMessage } })
      .catch(() => null);
    transitioned = true;
  }
  if (deployment.buildId) {
    await client.build
      ?.updateMany({
        where: { id: deployment.buildId, status: { in: ["QUEUED", "RUNNING"] } },
        data: { status: "FAILED", completedAt: now },
      })
      .catch(() => null);
  }
  await client.deploymentJob
    ?.updateMany({
      where: { deploymentId: deployment.id, status: { notIn: ["SUCCEEDED", "FAILED", "CANCELLED"] } },
      data: {
        status: "FAILED",
        errorMessage,
        completedAt: now,
        payload: null,
        leaseOwner: null,
        leaseExpiresAt: null,
        orchestratorLeaseUntil: null,
      },
    })
    .catch(() => null);
  logEventBus.publish(deployment.id, {
    stream: "stderr",
    message: `[syncbay] Deployment failed: ${errorMessage}`,
    timestamp: now.toISOString(),
  });
  logEventBus.recordError(deployment.id, errorMessage);
  await restoreRoutesAfterFailure(client, deployment);
  return transitioned;
}

const timeOf = (value: unknown): number => {
  const t = value instanceof Date ? value.getTime() : typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(t) ? t : 0;
};

/**
 * Control-plane lines emitted by every orchestrator pass over a deployment (the
 * initial dispatch and each recovery resume). They describe the control plane
 * re-attaching to a runner job, not the runner making progress, so they must
 * never count as progress for the stuck timeout: a hung runner job that the
 * sweep resumes every poll budget (~4 min) re-emitted this whole preamble each
 * cycle, which kept resetting the no-progress clock and left the deployment
 * DEPLOYING in a resume/hand-off loop until the 30-min hard cap. Runner output
 * relayed into the log (`[pipeline] …`, build/app output, `[runner] Job …
 * succeeded/failed`) is real progress and is not matched here.
 */
const ORCHESTRATOR_CYCLE_LINE =
  /^(?:\[syncbay\] (?:Deployment initiated|Target commit:|Resuming deployment|Awaiting runner allocation)|\[build\] Status updated to BUILDING|\[env\] (?:Injected \d+ environment variables|Linked managed database variables:)|\[runner\] (?:Dispatching build |Executing deployment via |Build job \S+ (?:enqueued\/running\. Awaiting completion|still \S+; handing off to the recovery sweep))|\[runner:warn\] Status polling error)/;

export function isOrchestratorCycleLogLine(line: string): boolean {
  return ORCHESTRATOR_CYCLE_LINE.test(String(line || "").trim());
}

/**
 * Latest real progress for a deployment: its start, the runner heartbeat (pull mode,
 * or new runner output recorded by the engine), or the newest persisted log line
 * that is not a control-plane cycle line (see above) — a sweep that resumes a hung
 * build every poll budget must not keep resetting the clock. `job.updatedAt` is
 * deliberately not progress: lease renewals bump it while an orchestrator polls a
 * hung runner job.
 */
async function lastProgressAt(client: Client, deployment: any): Promise<number> {
  let latest = Math.max(
    timeOf(deployment.startedAt),
    timeOf(deployment.createdAt),
    timeOf(deployment.job?.startedAt),
    timeOf(deployment.job?.heartbeatAt)
  );
  const logs = client.deploymentLog;
  if (typeof logs?.findMany === "function") {
    // Bounded scan of the newest lines, skipping cycle lines in code (their
    // shapes are suffix-dependent, so a prefix filter cannot express them).
    // If every recent line is a cycle line, progress falls back to the start /
    // heartbeat timestamps above, which a resume no longer refreshes.
    const rows: any[] = await logs
      .findMany({
        where: { deploymentId: deployment.id },
        orderBy: { ts: "desc" },
        take: 100,
        select: { line: true, ts: true },
      })
      .catch(() => []);
    for (const row of rows) {
      if (isOrchestratorCycleLogLine(row?.line)) continue;
      latest = Math.max(latest, timeOf(row?.ts));
      break; // newest real-progress line found; older ones cannot beat it
    }
  } else if (typeof logs?.findFirst === "function") {
    const row = await logs
      .findFirst({
        where: { deploymentId: deployment.id, NOT: { line: { startsWith: "[syncbay] Resuming" } } },
        orderBy: { ts: "desc" },
        select: { ts: true },
      })
      .catch(() => null);
    latest = Math.max(latest, timeOf(row?.ts));
  }
  return latest;
}

/**
 * Duplicate in-flight deployments of one service (double-clicked redeploy, clean
 * rebuild while one was deploying, a resume racing a fresh deploy): keep the newest,
 * SUPERSEDE the rest. Without this the dashboard shows two DEPLOYING rows and both
 * builds queue on the single-slot runner. Race-safe via updateMany on in-flight status.
 */
export async function supersedeDuplicateInFlight(
  opts: { client?: Client; now?: Date } = {}
): Promise<{ superseded: string[] }> {
  const client = opts.client || db;
  const now = opts.now || new Date();
  const superseded: string[] = [];
  if (typeof client.deployment?.findMany !== "function") return { superseded };
  const rows: any[] = await client.deployment
    .findMany({
      where: { status: { in: IN_FLIGHT } },
      orderBy: { createdAt: "desc" },
      take: 200,
      select: { id: true, buildId: true, serviceId: true, status: true, createdAt: true },
    })
    .catch(() => []);
  const seenServices = new Set<string>();
  for (const dep of rows) {
    if (!dep.serviceId) continue;
    if (!seenServices.has(dep.serviceId)) {
      seenServices.add(dep.serviceId); // newest in-flight for this service wins
      continue;
    }
    const res = await client.deployment
      .updateMany({
        where: { id: dep.id, status: { in: IN_FLIGHT } },
        data: {
          status: dep.status === "QUEUED" ? "CANCELLED" : "SUPERSEDED",
          completedAt: now,
          errorMessage: "Superseded by a newer deployment of this service",
        },
      })
      .catch(() => null);
    if (!res || res.count === 0) continue;
    superseded.push(dep.id);
    await client.deploymentJob
      ?.updateMany({
        where: { deploymentId: dep.id, status: { notIn: ["SUCCEEDED", "FAILED", "CANCELLED"] } },
        data: { status: "CANCELLED", payload: null, completedAt: now, leaseOwner: null, leaseExpiresAt: null, orchestratorLeaseUntil: null },
      })
      .catch(() => null);
    if (dep.buildId) {
      await client.build
        ?.updateMany({ where: { id: dep.buildId, status: { in: ["QUEUED", "RUNNING"] } }, data: { status: "FAILED", completedAt: now } })
        .catch(() => null);
    }
    logEventBus.publish(dep.id, {
      stream: "system",
      message: "[syncbay] Superseded by a newer deployment of this service",
      timestamp: now.toISOString(),
    });
  }
  return { superseded };
}

/**
 * Step 1: fail in-flight deployments that are stuck. Cheap (indexed status/createdAt
 * scan, bounded) and safe to run from request paths; see `maybeFailStuckDeployments`.
 */
export async function failStuckDeployments(
  opts: Pick<RecoveryOptions, "client" | "now" | "stuckMs" | "maxDurationMs"> = {}
): Promise<{ failed: string[]; errors: Array<{ deploymentId: string; message: string }> }> {
  const client = opts.client || db;
  const now = opts.now || new Date();
  const stuckMs = opts.stuckMs ?? deployStuckTimeoutMs();
  const maxDurationMs = opts.maxDurationMs ?? deployMaxDurationMs();
  const result = { failed: [] as string[], errors: [] as Array<{ deploymentId: string; message: string }> };
  if (typeof client.deployment?.findMany !== "function") return result;

  // Only deployments old enough to possibly be stuck need their progress checked.
  const candidates: any[] = await client.deployment
    .findMany({
      where: { status: { in: IN_FLIGHT }, createdAt: { lt: new Date(now.getTime() - Math.min(stuckMs, maxDurationMs)) } },
      orderBy: { createdAt: "asc" },
      take: 50,
      select: {
        id: true,
        buildId: true,
        serviceId: true,
        status: true,
        createdAt: true,
        startedAt: true,
        job: { select: { startedAt: true, heartbeatAt: true, driverType: true, runnerJobId: true } },
      },
    })
    .catch(() => []);

  for (const deployment of candidates) {
    try {
      const ageMs = now.getTime() - timeOf(deployment.createdAt);
      const progressAt = await lastProgressAt(client, deployment);
      const silentMs = progressAt ? now.getTime() - progressAt : ageMs;
      const overHardCap = ageMs > maxDurationMs;
      if (!overHardCap && silentMs <= stuckMs) continue;
      const minutes = (ms: number) => Math.max(1, Math.round(ms / 60_000));
      const message = overHardCap
        ? `Deployment timed out: still ${deployment.status} after ${minutes(ageMs)} min (limit ${minutes(maxDurationMs)} min). ` +
          `The runner may be unreachable or the build hung; check runner health (RUNNER_URL /health) and redeploy.`
        : `Deployment timed out: no build log or runner heartbeat progress for ${minutes(silentMs)} min while ${deployment.status} ` +
          `(limit ${minutes(stuckMs)} min). The runner may be unreachable or the build hung; check runner health (RUNNER_URL /health) and redeploy.`;
      if (await failDeployment(client, deployment, message, now)) result.failed.push(deployment.id);
    } catch (err: any) {
      result.errors.push({ deploymentId: deployment.id, message: err?.message || String(err) });
    }
  }
  return result;
}

// ─── Opportunistic trigger (status/list reads) ────────────────────────────────

const globalForRecovery = globalThis as unknown as {
  __syncbay_stuck_sweep?: { lastRunAt: number; inFlight: Promise<unknown> | null };
};
const stuckSweepState = globalForRecovery.__syncbay_stuck_sweep ?? { lastRunAt: 0, inFlight: null };
globalForRecovery.__syncbay_stuck_sweep = stuckSweepState;

/**
 * Runs the stuck timeout at most once per `throttleMs` (default 30 s) per process,
 * coalescing concurrent callers. Awaited by deployment reads so the response already
 * shows FAILED instead of a deployment stuck DEPLOYING since before the last cron
 * tick — or forever, when no cron is configured. Never throws.
 */
export async function maybeFailStuckDeployments(
  opts: { throttleMs?: number; client?: Client; now?: Date } = {}
): Promise<void> {
  const throttleMs = opts.throttleMs ?? 30_000;
  const nowMs = (opts.now || new Date()).getTime();
  if (stuckSweepState.inFlight) {
    await stuckSweepState.inFlight.catch(() => null);
    return;
  }
  if (nowMs - stuckSweepState.lastRunAt < throttleMs) return;
  stuckSweepState.lastRunAt = nowMs;
  stuckSweepState.inFlight = supersedeDuplicateInFlight({ client: opts.client, now: opts.now })
    .then(() => failStuckDeployments({ client: opts.client, now: opts.now }))
    .then((r) => {
      if (r.failed.length) console.warn(`[recovery] stuck timeout failed deployment(s): ${r.failed.join(", ")}`);
    })
    .catch((err: any) => console.warn(`[recovery] opportunistic stuck sweep failed: ${err?.message}`))
    .finally(() => {
      stuckSweepState.inFlight = null;
    });
  await stuckSweepState.inFlight;
}

export async function recoverStaleDeployments(opts: RecoveryOptions = {}): Promise<RecoveryReport> {
  const client = opts.client || db;
  const now = opts.now || new Date();
  const limit = opts.limit ?? 5;
  void opts.graceMs; // retained for API compatibility; lease lapse is the orphan proof
  const legacyStaleMs = opts.legacyStaleMs ?? 30 * 60_000;
  const execute = opts.execute || executeDeployment;
  const report: RecoveryReport = { requeued: [], resumed: [], rerun: [], failed: [], timedOut: [], superseded: [], errors: [] };
  const jobs = client.deploymentJob;
  if (!jobs?.findMany) return report;

  // 0. One in-flight deployment per service: supersede older duplicates.
  report.superseded.push(...(await supersedeDuplicateInFlight({ client, now })).superseded);

  // 1. Stuck timeout first: never resume a deployment that has already blown its budget.
  const stuck = await failStuckDeployments({ client, now, stuckMs: opts.stuckMs, maxDurationMs: opts.maxDurationMs });
  report.timedOut.push(...stuck.failed);
  report.failed.push(...stuck.failed);
  report.errors.push(...stuck.errors);

  // 2. Expired pull-mode runner leases.
  const expired: any[] = await jobs.findMany({
    where: { mode: "pull", status: "RUNNING", leaseExpiresAt: { lt: now } },
    take: 50,
  });
  for (const job of expired) {
    const exhausted = job.attempts >= job.maxAttempts;
    if (exhausted && job.deploymentId) {
      // Fail the deployment itself, not just its job, or it stays DEPLOYING forever.
      const deployment = await client.deployment
        ?.findUnique({ where: { id: job.deploymentId }, select: { id: true, buildId: true, serviceId: true, status: true } })
        .catch(() => null);
      if (deployment && IN_FLIGHT.includes(deployment.status)) {
        const failed = await failDeployment(
          client,
          deployment,
          `Runner lease expired after ${job.attempts} attempt(s): the pull-mode runner stopped heartbeating`,
          now
        );
        if (failed) report.failed.push(job.deploymentId);
        continue;
      }
    }
    const res = await jobs.updateMany({
      where: { id: job.id, status: "RUNNING", leaseExpiresAt: { lt: now } },
      data: exhausted
        ? { status: "FAILED", errorMessage: `Runner lease expired after ${job.attempts} attempt(s)`, completedAt: now, leaseOwner: null, leaseExpiresAt: null, payload: null }
        : { status: "QUEUED", leaseOwner: null, leaseExpiresAt: null },
    });
    if (res.count > 0) (exhausted ? report.failed : report.requeued).push(job.deploymentId || job.id);
  }

  // 3. Orphaned orchestration.
  const orphans: any[] = await jobs.findMany({
    where: {
      kind: "deploy",
      status: { notIn: ["CANCELLED", "FAILED", "SUCCEEDED"] },
      // A lapsed/null orchestrator lease already proves no live invocation owns it
      // (a live one renews every 15 s); an extra updatedAt grace only delayed resume
      // by a minute after every hand-off. graceMs still applies to never-dispatched
      // jobs below via the claim race in scheduleDeployment.
      OR: [{ orchestratorLeaseUntil: null }, { orchestratorLeaseUntil: { lt: now } }],
      deployment: { status: { in: IN_FLIGHT } },
    },
    orderBy: { createdAt: "asc" },
    take: limit,
  });

  const tasks = orphans.map(async (job) => {
    const deploymentId: string = job.deploymentId;
    // Take the orchestrator lease; a concurrent sweep or a live invocation wins otherwise.
    const claimed = await jobs.updateMany({
      where: { id: job.id, OR: [{ orchestratorLeaseUntil: null }, { orchestratorLeaseUntil: { lt: now } }] },
      data: { orchestratorLeaseUntil: new Date(Date.now() + orchestratorLeaseMs()) },
    });
    if (claimed.count === 0) return;

    const options: TriggerOptions = {
      ...(job.options || {}),
      serviceId: job.serviceId,
      ...(opts.pollBudgetMs ? { pollBudgetMs: opts.pollBudgetMs } : {}),
    };
    const canResume = Boolean(job.runnerJobId) && job.driverType && job.driverType !== "local";
    try {
      if (canResume) {
        report.resumed.push(deploymentId);
        await execute(deploymentId, job.buildId, job.serviceId, {
          ...options,
          resume: { runnerJobId: job.runnerJobId, driverType: job.driverType },
        });
        return;
      }
      if (job.mode === "push" && job.attempts + 1 >= job.maxAttempts) {
        const deployment = await client.deployment
          ?.findUnique({ where: { id: deploymentId }, select: { id: true, buildId: true, serviceId: true } })
          .catch(() => null);
        await failDeployment(
          client,
          deployment || { id: deploymentId, buildId: job.buildId, serviceId: job.serviceId },
          `Deployment orchestration lost ${job.attempts + 1} time(s)`,
          now
        );
        report.failed.push(deploymentId);
        return;
      }
      await jobs.update({ where: { id: job.id }, data: { attempts: { increment: 1 } } });
      report.rerun.push(deploymentId);
      await execute(deploymentId, job.buildId, job.serviceId, options);
    } catch (err: any) {
      report.errors.push({ deploymentId, message: err?.message || String(err) });
    }
  });
  await Promise.allSettled(tasks);

  // 4. Legacy in-flight deployments with no job row.
  const legacy: any[] = await client.deployment
    .findMany({
      where: { status: { in: IN_FLIGHT }, createdAt: { lt: new Date(now.getTime() - legacyStaleMs) }, job: { is: null } },
      select: { id: true, buildId: true, serviceId: true },
      take: 50,
    })
    .catch(() => []);
  for (const dep of legacy) {
    if (report.failed.includes(dep.id)) continue;
    if (await failDeployment(client, dep, "Deployment orchestration lost (no durable job)", now)) {
      report.failed.push(dep.id);
    }
  }

  return report;
}
