import { db } from "@/lib/db";
import { logEventBus } from "@/lib/telemetry/event-bus";
import { resolveEnvironmentVariables, type DatabaseRef } from "@/lib/buildpack/resolver";
import { generateDefaultSubdomain, resolveServiceHostnames } from "@/lib/domains/service-hosts";
import { claimDefaultHostname } from "@/lib/domains/claim";
import { resolveGithubToken } from "@/lib/github";
import { assertServiceMayRun } from "@/lib/admin/guards";
import { registerServiceRouteAsync } from "@/lib/edge/service-registry";
import { deployPriority } from "./runner-pool";
import { applyDatabaseEnv } from "@/lib/database-provider";
import { maybeDecrypt } from "@/lib/crypto/env-encryption";
import { requestTunnelReload } from "@/lib/tunnel/tunnel-sync";
import { loadServiceVolumes } from "@/lib/orchestrator/volume-payload";
import {
  getRunnerDriver,
  RunnerDriverFactory,
  AuthenticationError,
  isTerminalPollError,
  pollBackoffDelay,
  type BuildDispatchParams,
  type BuildDispatchResult,
  type BuildStatusResult,
} from "@/lib/orchestrator/runner-driver";
import { onDeploymentActive, onDeploymentFailed, resolveProbeTargets } from "@/lib/orchestrator/lifecycle";
import { runnerFallbackLocalEnabled } from "@/lib/orchestrator/runner-config";
import { coerceInstanceType, isTierGrandfathered, tierEnforcementMode } from "@/lib/tiers";
import { deployPollBudgetMs, markJobDispatched, recordJobProgress, releaseOrchestratorLease, renewOrchestratorLease } from "@/lib/orchestrator/job-queue";
import { redactSecrets } from "@/lib/telemetry/redact";
import { presignTarballDownload } from "@/lib/prebuilt-tarball";
import { parseReplicaPorts, replicaUpstreams } from "@/lib/replicas";

export interface TriggerOptions {
  serviceId: string;
  commitSha?: string;
  commitMessage?: string;
  userId?: string;
  cleanBuild?: boolean;
  driverType?: "LOCAL" | "CLOUD" | "webhook" | "queue" | "ssh" | "local";
  /** Recovery: resume polling a runner job that is already building this deployment. */
  resume?: { runnerJobId: string; driverType: string };
  /** How long to poll the runner before handing off to the recovery sweep (default `DEPLOY_POLL_BUDGET_MS`). */
  pollBudgetMs?: number;
}

interface LiveRoute {
  port: number;
  isLocal: boolean;
}

/** The instance currently serving a service (its newest ACTIVE deployment other than `exceptDeploymentId`). */
async function findLiveRoute(serviceId: string, exceptDeploymentId: string): Promise<LiveRoute | null> {
  try {
    const live = await db.deployment.findFirst({
      where: { serviceId, status: "ACTIVE", id: { not: exceptDeploymentId }, assignedPort: { not: null } },
      orderBy: { createdAt: "desc" },
      select: { assignedPort: true, runnerDriver: true, cfContainerId: true },
    });
    if (!live?.assignedPort) return null;
    const isLocal = live.runnerDriver === "local" || Boolean(live.cfContainerId?.startsWith("proc_") && !process.env.RUNNER_URL);
    return { port: live.assignedPort, isLocal };
  } catch {
    return null;
  }
}

const TERMINAL_STATUSES = ["ACTIVE", "FAILED", "CANCELLED", "CRASHED", "SUPERSEDED", "SLEEPING"];

/**
 * True when another actor (stuck timeout, cancel) already moved this deployment to a
 * terminal state. A late-finishing orchestrator must not overwrite that verdict —
 * e.g. resurrecting a deployment the recovery sweep failed as stuck.
 */
async function deploymentAlreadyTerminal(deploymentId: string): Promise<string | null> {
  try {
    const current = await db.deployment.findUnique({ where: { id: deploymentId }, select: { status: true } });
    return current && TERMINAL_STATUSES.includes(current.status) ? current.status : null;
  } catch {
    return null;
  }
}

/**
 * Executes full PaaS deployment lifecycle (F9, F10, F11)
 * Transitions: QUEUED -> BUILDING -> DEPLOYING -> ACTIVE (or FAILED)
 * Emits real-time logs via logEventBus for SSE streaming
 */
export async function executeDeployment(
  deploymentId: string,
  buildId: string,
  serviceId: string,
  options: TriggerOptions = { serviceId }
) {
  const commit = options.commitSha || "branch HEAD";
  const message = options.commitMessage || "Deployment via console";

  const log = (message: string, stream: "stdout" | "stderr" | "system" = "system") => {
    logEventBus.publish(deploymentId, {
      stream,
      message,
      timestamp: new Date().toISOString(),
    });
  };

  const targetHostnames = new Set<string>();
  let liveRoute: LiveRoute | null = null;
  /** Routes for a deploy in progress: the live version keeps its route; otherwise the splash shows `status`. */
  const setInFlightRoutes = async (status: "BUILDING" | "DEPLOYING" | "FAILED") => {
    for (const host of targetHostnames) {
      if (liveRoute) {
        await registerServiceRouteAsync(host, liveRoute.port, "ACTIVE", `http://127.0.0.1:${liveRoute.port}`, liveRoute.isLocal);
      } else {
        await registerServiceRouteAsync(host, undefined, status);
      }
    }
  };

  try {
    // A deployment another actor already settled (stuck timeout, cancel) is never
    // resurrected by a late resume/rerun; retries create a new deployment row.
    const settled = await deploymentAlreadyTerminal(deploymentId);
    if (settled === "FAILED" || settled === "CANCELLED" || settled === "SUPERSEDED") {
      log(`[syncbay] Deployment already ${settled}; not executing it again`, "system");
      return { status: settled, url: undefined, port: undefined, containerId: undefined };
    }
    // A resume re-attaches to the runner job already building this deployment:
    // it must not look like a fresh start. Resetting `startedAt` (or re-emitting
    // the dispatch preamble below) on every recovery cycle fed the stuck
    // timeout fresh "progress" each poll budget, so a hung runner job looped
    // resume → hand-off → resume instead of failing as stuck.
    const resuming = Boolean(options.resume);
    if (options.resume) {
      log(`[syncbay] Resuming deployment for service ${serviceId} (runner job ${options.resume.runnerJobId})`, "system");
    } else {
      log(`[syncbay] Deployment initiated for service ${serviceId}`, "system");
      log(`[syncbay] Target commit: ${commit} — "${message}"`, "system");
    }
    await renewOrchestratorLease(deploymentId);
    // Staff moderation: nothing of a suspended workspace or a taken-down service is started.
    await assertServiceMayRun(serviceId);

    // Phase 1: Update to BUILDING (a resume keeps the original start times and
    // does not flip DEPLOYING back to BUILDING)
    await db.build.update({
      where: { id: buildId },
      data: { status: "RUNNING", ...(resuming ? {} : { startedAt: new Date() }) },
    }).catch(() => null);

    if (!resuming) {
      await db.deployment.update({
        where: { id: deploymentId },
        data: { status: "BUILDING", startedAt: new Date() },
      }).catch(() => null);

      log(`[build] Status updated to BUILDING`, "system");
    }

    // Fetch service details and variables
    const service = await db.service.findUnique({
      where: { id: serviceId },
      include: {
        variables: true,
        domains: true,
        environment: {
          include: {
            databases: true,
            project: true,
          },
        },
      },
    });

    const envName = service?.environment?.name || "production";
    const serviceName = service?.name || "web";
    // The service answers on its own Domain rows. The generated platform host is claimed here
    // (suffixed when another service already owns `<service>-<env>.syncbay.app`), never assumed
    // from the name: two services with the same name must not route each other's address.
    const defaultUrl = service
      ? await claimDefaultHostname(db, { id: service.id, name: serviceName, environment: { name: envName } }).catch(() =>
          generateDefaultSubdomain(serviceName, envName)
        )
      : generateDefaultSubdomain(serviceName, envName);
    for (const host of resolveServiceHostnames({
      name: serviceName,
      environment: service?.environment,
      domains: [{ hostname: defaultUrl, isGenerated: true }, ...(service?.domains || [])],
    })) {
      targetHostnames.add(host);
    }

    // A version that is already live keeps serving while this one builds (and stays live if this
    // one fails). Only a service with nothing running shows the build splash.
    liveRoute = await findLiveRoute(serviceId, deploymentId);

    // Register initial state in Edge Service Registry (routes traffic to preview splash while building)
    await setInFlightRoutes("BUILDING");

    // Check if repository needs authenticated git clone credentials
    let resolvedRepoUrl = service?.repoUrl || undefined;
    if (resolvedRepoUrl && (() => { try { return new URL(resolvedRepoUrl).hostname === "github.com"; } catch { return false; } })() && !resolvedRepoUrl.includes("@")) {
      try {
        // Deploys nobody is signed in for (webhooks, cron recovery, always-on restarts) use a
        // token of the project's workspace; a revoked token is skipped.
        const githubToken = await resolveGithubToken({ projectId: service?.environment?.projectId, userId: options.userId });
        if (!githubToken) {
          log(`[git:warn] No working GitHub connection in this workspace; cloning without credentials (private repositories fail). Sign in with GitHub again to reconnect.`, "system");
        }
        if (githubToken) {
          resolvedRepoUrl = resolvedRepoUrl.replace(
            /https?:\/\/github\.com\//i,
            `https://x-access-token:${githubToken}@github.com/`
          );
          if (!resolvedRepoUrl.endsWith(".git")) {
            resolvedRepoUrl += ".git";
          }
        }
      } catch {
        // Keep original repoUrl
      }
    }

    // Defer runtime detection and build plan generation to the runner
    // once the repository is actually cloned and analyzed.
    if (!resuming) log(`[syncbay] Awaiting runner allocation...`, "system");

    // Resolve environment variables & cross-service references
    const rawVars = service?.variables?.map((v) => ({
      key: v.key,
      value: v.value,
      isSecret: v.isSecret,
    })) || [];

    const dbRefs: DatabaseRef[] = (service?.environment?.databases || []).map((d) => ({
      name: d.name,
      provider: d.provider,
      connectionUrl: d.connectionUrl ? maybeDecrypt(d.connectionUrl) : `postgres://user:pass@localhost:5432/${d.name}`,
    }));

    const resolved = resolveEnvironmentVariables(rawVars, {
      services: [{ name: serviceName, port: service?.port || 3000 }],
      databases: dbRefs,
      systemVariables: { ENVIRONMENT: envName },
    });
    if (!resuming) log(`[env] Injected ${resolved.length} environment variables into runtime container`, "stdout");

    const envMap: Record<string, string> = {};
    for (const v of resolved) {
      envMap[v.key] = v.value;
    }
    // Managed databases: DATABASE_URL / REDIS_URL / <NAME>_URL, never overriding user-set keys
    const dbInjected = applyDatabaseEnv(envMap, service?.environment?.databases || []);
    if (dbInjected.length && !resuming) log(`[env] Linked managed database variables: ${dbInjected.join(", ")}`, "stdout");

    // Phase 2: Update to DEPLOYING
    await db.deployment.update({
      where: { id: deploymentId },
      data: { status: "DEPLOYING" },
    }).catch(() => null);

    await setInFlightRoutes("DEPLOYING");

    // Phase 2.5: Dispatch to Runner Driver Subsystem
    let driver = getRunnerDriver((options.resume?.driverType as TriggerOptions["driverType"]) ?? options.driverType);
    if (!resuming) log(`[runner] Executing deployment via ${driver.type.toUpperCase()} runner driver...`, "system");

    const dispatchOnLog = (line: string) => {
      let stream: "stdout" | "stderr" | "system" = "stdout";
      const trimmed = line.trim();
      if (
        trimmed.includes("[build:error]") ||
        trimmed.includes("[app:error]") ||
        trimmed.includes("[app:stderr]") ||
        trimmed.includes("[error]") ||
        trimmed.startsWith("Error:") ||
        /error:\s+/i.test(trimmed)
      ) {
        stream = "stderr";
      } else if (
        trimmed.startsWith("[pipeline]") ||
        trimmed.startsWith("[runner]") ||
        trimmed.startsWith("[build]") ||
        trimmed.startsWith("[deploy]") ||
        trimmed.startsWith("[proxy]") ||
        trimmed.startsWith("[syncbay]") ||
        trimmed.startsWith("[health]") ||
        trimmed.startsWith("[env]")
      ) {
        stream = "system";
      }
      log(line, stream);
    };

    let prebuiltTarball: BuildDispatchParams["prebuiltTarball"];
    if (service?.sourceType === "prebuilt-tarball") {
      if (!(service as any).artifactKey || !(service as any).artifactSha256 || !(service as any).artifactSizeBytes) throw new Error("Prebuilt tarball service has no uploaded artifact; request a tarball upload first");
      const meta = { sizeBytes: (service as any).artifactSizeBytes, checksumSha256: (service as any).artifactSha256, commitSha: (service as any).artifactCommitSha || "", nodeMajor: (service as any).artifactNodeMajor || 22, arch: (service as any).artifactArch || "amd64" };
      prebuiltTarball = { url: await presignTarballDownload(serviceId, (service as any).artifactKey, meta), sha256: meta.checksumSha256, sizeBytes: meta.sizeBytes, commitSha: meta.commitSha, nodeMajor: meta.nodeMajor, arch: meta.arch };
    }
    const dispatchParams: BuildDispatchParams = {
      deploymentId,
      buildId,
      serviceId,
      serviceName,
      repoUrl: service?.sourceType === "prebuilt-image" || service?.sourceType === "prebuilt-tarball" ? undefined : resolvedRepoUrl,
      branch: service?.branch || undefined,
      commitSha: options.commitSha,
      commitMessage: message,
      rootDir: service?.rootDir || undefined,
      buildCommand: service?.buildCommand || undefined,
      startCommand: service?.startCommand || undefined,
      dockerfile: service?.sourceType === "prebuilt-image" ? undefined : undefined,
      prebuiltImage: service?.sourceType === "prebuilt-image" ? service?.dockerImage || undefined : undefined,
      prebuiltTarball,
      port: service?.port || 3000,
      targetPort: service?.port || 3000,
      healthCheckPath: service?.healthCheckUrl || undefined,
      cleanBuild: options.cleanBuild,
      environmentVariables: envMap,
      // Authorised managed databases for this service: the runner connects exactly these
      // database containers to the service's isolated network at deploy time.
      databaseIds: (service?.environment?.databases || []).map((d) => d.id),
      volumes: await loadServiceVolumes(serviceId),
      subdomain: defaultUrl,
      instanceType: coerceInstanceType(service?.instanceType),
      tierEnforcement: tierEnforcementMode(),
      tierGrandfathered: isTierGrandfathered(service?.createdAt),
      priority: deployPriority({ prebuilt: service?.sourceType === "prebuilt-image" || service?.sourceType === "prebuilt-tarball" }),
      replicas: Math.max(1, Math.min(8, Number((service as any)?.replicas) || 1)),
      onLog: dispatchOnLog,
    };

    let dispatchRes: BuildDispatchResult;
    try {
      dispatchRes = options.resume
        ? { jobId: options.resume.runnerJobId, driverType: driver.type, status: "BUILDING" }
        : await driver.dispatchBuild(dispatchParams);
    } catch (dispatchErr: any) {
      // If remote runner dispatch failed (HTTP 530 Cloudflare tunnel error, 502/503/504, connection refused, or timeout),
      // fall back to the local runner driver. Authentication failures are never masked by a fallback, and the
      // fallback can be disabled with RUNNER_FALLBACK_LOCAL=false (or RUNNER_FORCE_REMOTE=true).
      const isAuthError =
        dispatchErr instanceof AuthenticationError || dispatchErr?.code === "AUTHENTICATION_ERROR";
      // RUNNER_FALLBACK_LOCAL is canonical (legacy RUNNER_FALLBACK=amplify/ec2/none also
      // disables it); on a serverless/production control plane the local driver is
      // simulated, so the fallback defaults off there — see runner-config.ts.
      const fallbackEnabled = runnerFallbackLocalEnabled();
      if (isAuthError) {
        log(`[runner:error] Remote runner rejected authentication (${dispatchErr.message}). Check RUNNER_SECRET on both sides; not falling back to local.`, "stderr");
      }
      if (driver.type !== "local" && !fallbackEnabled && !isAuthError) {
        log(`[runner:error] Remote runner dispatch failed (${dispatchErr.message}). Local fallback is disabled (RUNNER_FALLBACK_LOCAL=false in production); failing the deployment instead of simulating it.`, "stderr");
      }
      if (driver.type !== "local" && fallbackEnabled && !isAuthError) {
        log(`[runner:warn] Remote runner dispatch failed (${dispatchErr.message}). Activating local runner driver fallback...`, "system");
        driver = RunnerDriverFactory.createDriver("local");
        dispatchRes = await driver.dispatchBuild(dispatchParams);
      } else {
        throw dispatchErr;
      }
    }

    await markJobDispatched(deploymentId, driver.type, dispatchRes.jobId, { resume: resuming });
    const runnerMeta: Record<string, any> = { ...(dispatchRes.metadata || {}) };
    let finalStatus = dispatchRes.status;
    let assignedPort = dispatchRes.assignedPort || service?.port || 3000;
    let containerId = dispatchRes.containerId;
    let lastErrorMessage: string | undefined;
    let lastExitCode: number | undefined;
    const withExitCode = (msg: string) =>
      lastExitCode === undefined || /exit(?:ed with)? code \d+/i.test(msg) ? msg : `${msg} (exit code ${lastExitCode})`;

    if (finalStatus !== "ACTIVE" && finalStatus !== "FAILED" && finalStatus !== "CANCELLED") {
      if (!resuming) log(`[runner] Build job ${dispatchRes.jobId} enqueued/running. Awaiting completion...`, "system");
      const pollStart = Date.now();
      const timeoutMs = options.pollBudgetMs ?? deployPollBudgetMs();
      let lastRenew = Date.now();
      let lastLogCount = 0;
      // Resumed by the recovery sweep: the runner returns its whole log again, and the lines relayed
      // before the hand-off are already stored. Skip each of those once (stored lines are redacted).
      // Bounded: only the newest 2000 stored lines can still be in the runner's
      // ring buffer, so dedupe state (and this query) stays capped however
      // chatty the build was; entries are deleted as they are consumed.
      const relayed = new Map<string, number>();
      if (options.resume) {
        const rows = await db.deploymentLog
          .findMany({ where: { deploymentId }, orderBy: { ts: "desc" }, take: 2000, select: { line: true } })
          .catch(() => [] as Array<{ line: string }>);
        for (const r of rows) relayed.set(r.line, (relayed.get(r.line) ?? 0) + 1);
      }
      let consecutivePollErrors = 0;
      let lastSeenStatus: string = finalStatus;
      // Poll health, distinct from build progress: a bare successful poll must
      // not reset the stuck clock (recordJobProgress is only for real runner
      // output / advancing runner lastProgressAt), but it does drive the
      // error backoff reset and tells a hand-off apart from a dead runner.
      let lastPollOkAt = 0;
      let lastRunnerProgressAt = "";
      let lastProgressRecordAt = 0;
      let nextPollDelayMs = 1000;
      while (Date.now() - pollStart < timeoutMs) {
        await new Promise((r) => setTimeout(r, Math.min(nextPollDelayMs, Math.max(0, timeoutMs - (Date.now() - pollStart)))));
        if (Date.now() - lastRenew > 15000) {
          lastRenew = Date.now();
          await renewOrchestratorLease(deploymentId);
          // Superseded/cancelled while polling: stop the runner build so it frees
          // the slot for the newer deployment instead of building to completion.
          const settledNow = await deploymentAlreadyTerminal(deploymentId);
          if (settledNow === "SUPERSEDED" || settledNow === "CANCELLED" || settledNow === "FAILED") {
            log(`[syncbay] Deployment ${settledNow.toLowerCase()} while building; stopping runner job ${dispatchRes.jobId}`, "system");
            await driver.stopContainer(dispatchRes.jobId).catch(() => null);
            return { status: settledNow, url: `https://${defaultUrl}`, port: undefined, containerId };
          }
        }
        let check: BuildStatusResult;
        try {
          check = await driver.checkStatus(dispatchRes.jobId, { sinceLogCount: lastLogCount });
          consecutivePollErrors = 0;
          lastPollOkAt = Date.now();
          nextPollDelayMs = 1000;
        } catch (pollErr: any) {
          // Terminal poll errors (auth rejected, job unknown) cannot heal by
          // retrying: fail fast instead of polling until budget/stuck timeout.
          if (isTerminalPollError(pollErr)) {
            log(`[runner:error] Status polling failed terminally: ${pollErr.message}`, "stderr");
            throw pollErr;
          }
          // A status endpoint that stops answering mid-build (heavy build
          // saturating the small runner host: fetch failed / resets) does not
          // mean the build failed — the runner may still finish it. Failing
          // the deployment here (the old 10-error cap) killed builds the
          // recovery sweep could have resumed. Keep polling until the poll
          // budget ends, then hand off PENDING; the stuck timeout (10 min
          // with no real progress) is the verdict if it never recovers.
          // Polling-error lines are cycle lines in recovery.ts, so they do
          // not reset that clock. Log throttled to avoid flooding the log.
          consecutivePollErrors += 1;
          // Back off with jitter (1 s -> 15 s cap): a fixed 1 s retry against
          // a saturated/unreachable runner is load on exactly the host that
          // is failing to answer, and synchronises every resumed deployment.
          nextPollDelayMs = pollBackoffDelay(consecutivePollErrors);
          if (consecutivePollErrors === 1 || consecutivePollErrors % 10 === 0) {
            const sinceOk = lastPollOkAt ? `, last successful poll ${Math.round((Date.now() - lastPollOkAt) / 1000)}s ago` : "";
            log(`[runner:warn] Status polling error (${consecutivePollErrors} consecutive${sinceOk}): ${pollErr.message}. Retrying in ${nextPollDelayMs}ms until poll budget ends...`, "system");
          }
          continue;
        }
        finalStatus = check.status;
        if (check.port) assignedPort = check.port;
        if (check.containerId) containerId = check.containerId;
        if (check.errorMessage) lastErrorMessage = check.errorMessage;
        if (typeof check.exitCode === "number") lastExitCode = check.exitCode;
        if (check.metadata) Object.assign(runnerMeta, check.metadata);

        // Relay remote runner daemon logs to event bus. Webhook runners
        // return only lines after `sinceLogCount` plus `totalLogs` (the full
        // log re-sent every second is itself load on a saturated runner);
        // other drivers return the whole log, relayed from lastLogCount.
        {
          const totalLogs = typeof check.metadata?.totalLogs === "number" ? check.metadata.totalLogs : undefined;
          // Resume offset: if the runner's total went backwards (job
          // recreated / ring buffer reset), our offset points past its end
          // and every later poll would ask for lines that never come.
          // Realign to the runner's total so new lines flow again.
          if (totalLogs !== undefined && totalLogs < lastLogCount) lastLogCount = totalLogs;
          if (check.logs && Array.isArray(check.logs) && check.logs.length > 0) {
            const start = totalLogs === undefined ? lastLogCount : 0;
            let relayedAny = false;
            for (let i = start; i < check.logs.length; i++) {
              const key = redactSecrets(check.logs[i]);
              const seen = relayed.get(key);
              if (seen) {
                if (seen === 1) relayed.delete(key);
                else relayed.set(key, seen - 1);
                continue;
              }
              dispatchOnLog(check.logs[i]);
              relayedAny = true;
            }
            if (relayedAny) { lastProgressRecordAt = Date.now(); await recordJobProgress(deploymentId); }
          }
          // Advance the offset even when this poll returned no new lines
          // (all deduped, or offset was past the end), or it never moves.
          const newCount = totalLogs ?? (Array.isArray(check.logs) ? check.logs.length : lastLogCount);
          if (newCount > lastLogCount) lastLogCount = newCount;
          // Runner-reported progress (its last log/progress timestamp)
          // advancing is real heartbeat progress even between log flushes;
          // the first sighting on a resume is not (it may be hours old and
          // must not reset the stuck clock).
          const runnerProgressAt = typeof check.metadata?.lastProgressAt === "string" ? check.metadata.lastProgressAt : "";
          if (runnerProgressAt && lastRunnerProgressAt && runnerProgressAt > lastRunnerProgressAt && Date.now() - lastProgressRecordAt > 15_000) {
            lastProgressRecordAt = Date.now();
            await recordJobProgress(deploymentId);
          }
          if (runnerProgressAt) lastRunnerProgressAt = runnerProgressAt;
        }
        if (check.status !== lastSeenStatus) {
          lastSeenStatus = check.status;
          await recordJobProgress(deploymentId);
        }

        if (finalStatus === "ACTIVE" || finalStatus === "FAILED" || finalStatus === "CANCELLED") {
          if (check.errorMessage) {
            logEventBus.recordError(deploymentId, withExitCode(check.errorMessage));
          }
          break;
        }
      }
    }

    if (finalStatus !== "ACTIVE" && finalStatus !== "FAILED" && finalStatus !== "CANCELLED") {
      // Poll budget spent (serverless maxDuration): hand off to recoverStaleDeployments().
      log(`[runner] Build job ${dispatchRes.jobId} still ${finalStatus}; handing off to the recovery sweep`, "system");
      await releaseOrchestratorLease(deploymentId);
      return { status: "PENDING", url: `https://${defaultUrl}`, port: undefined, containerId };
    }

    if (finalStatus !== "ACTIVE") {
      const err = lastErrorMessage || logEventBus.getError(deploymentId) || `Runner build failed with status: ${finalStatus}`;
      throw new Error(withExitCode(err));
    }

    const targetPort = assignedPort || service?.port || 3000;
    log(`[deploy] Application container/process ${containerId || "active"} initialized on port ${targetPort}`, "system");

    // Phase 3: Blue/Green Health Check Verification
    const healthPath = service?.healthCheckUrl || "/health";
    log(`[health] Running blue/green health probe on port ${targetPort}${healthPath}...`, "stdout");
    const { primaryProbeUrl, rootProbeUrl, probeHeaders } = resolveProbeTargets(driver, runnerMeta, targetPort, healthPath);
    let isHealthy = false;

    // Only the runner can say an instance is simulated (mock executor); a real runner is probed even in AWS Lambda.
    const isSimulated = Boolean(runnerMeta.simulated);

    if (isSimulated) {
      isHealthy = true;
      log(`[health] Runner reported a simulated instance ${containerId || "active"} on port ${targetPort}; skipping HTTP probe`, "stdout");
    } else if (runnerMeta.healthVerifiedByRunner && !process.env.RUNNER_URL) {
      isHealthy = true;
      log(`[health] Health verified by the pull-mode runner (no RUNNER_URL route from the control plane)`, "stdout");
    } else {
      // Try /health then / on every iteration — both for network errors and bad status codes.
      // 50 retries × (5 s probe + 2 s gap) ≈ 3.5 min, well within the 300 s Lambda budget.
      const probeTargets = [
        { url: primaryProbeUrl, label: primaryProbeUrl },
        { url: rootProbeUrl, label: rootProbeUrl },
      ];
      outer: for (let i = 0; i < 65; i++) {
        for (const { url, label } of probeTargets) {
          try {
            const res = await fetch(url, {
              signal: AbortSignal.timeout(5000),
              headers: probeHeaders,
            });
            await res.body?.cancel().catch(() => undefined);
            if (res.status >= 200 && res.status < 500) {
              isHealthy = true;
              log(`[health] Health check passed on ${label} (HTTP ${res.status})`, "stdout");
              break outer;
            }
          } catch {
            // network error or timeout — try next target
          }
        }
        // Fast ramp: most apps answer within seconds; poll at 500ms early,
        // then back off to 2s. Same overall budget, quicker promotion.
        await new Promise((r) => setTimeout(r, i < 20 ? 500 : 2000));
      }
    }

    if (!isHealthy) {
      // The runner started this instance; do not leave it running behind a failed deployment.
      if (containerId) await driver.stopContainer(containerId).catch(() => null);
      throw new Error(
        `Deployment health check failed: application on port ${targetPort} did not respond to HTTP probes on ${healthPath} or /`
      );
    }

    const alreadyTerminal = await deploymentAlreadyTerminal(deploymentId);
    if (alreadyTerminal) {
      log(`[syncbay] Deployment was already marked ${alreadyTerminal} (stuck timeout or cancel); not promoting it to ACTIVE`, "system");
      if (containerId) await driver.stopContainer(containerId).catch(() => null);
      return { status: alreadyTerminal, url: `https://${defaultUrl}`, port: undefined, containerId };
    }

    // Shift traffic & promote to ACTIVE in Edge Service Registry
    const isLocalDriver = driver.type === "local";
    const replicaPorts = parseReplicaPorts(runnerMeta.replicaPorts).filter((p) => p !== targetPort);
    const affinity = { runnerId: runnerMeta.runnerId ? String(runnerMeta.runnerId) : undefined, runnerUrl: runnerMeta.runnerUrl ? String(runnerMeta.runnerUrl) : undefined };
    for (const host of targetHostnames) {
      await registerServiceRouteAsync(host, targetPort, "ACTIVE", `http://127.0.0.1:${targetPort}`, isLocalDriver, {
        ...affinity,
        ...(replicaPorts.length ? { upstreams: replicaUpstreams([targetPort, ...replicaPorts], affinity) } : {}),
      });
    }
    if (replicaPorts.length) log(`[replicas] ${replicaPorts.length + 1} prebuilt replicas live on ports ${[targetPort, ...replicaPorts].join(", ")}`, "system");
    log(`[proxy] Edge reverse proxy targets shifted to container instance ${containerId || "active"} on port ${targetPort}`, "system");
    log(`[proxy] Service routing live at: https://${defaultUrl}`, "system");

    await db.build.update({
      where: { id: buildId },
      data: {
        status: "SUCCEEDED",
        completedAt: new Date(),
        ...(runnerMeta.strategy && { builder: String(runnerMeta.strategy) }),
        ...(runnerMeta.stack && { detectedStack: String(runnerMeta.stack) }),
      },
    }).catch(() => null);

    await db.deployment.updateMany({
      where: { id: deploymentId, status: { in: ["QUEUED", "BUILDING", "DEPLOYING"] } },
      data: {
        status: "ACTIVE",
        cfContainerId: containerId,
        assignedPort: targetPort,
        replicaPorts,
        ...(runnerMeta.runnerId ? { runnerId: String(runnerMeta.runnerId) } : {}),
        ...(runnerMeta.runnerUrl ? { runnerUrl: String(runnerMeta.runnerUrl) } : {}),
        completedAt: new Date(),
        errorMessage: null,
      },
    }).catch(() => null);

    // `Service.port` is the port the app listens on inside its container. The host port the runner
    // assigned lives on the deployment (`assignedPort`). When the runner had to detect the app's
    // real port, remember it so the next deploy maps it correctly on the first try.
    const detectedAppPort = Number(runnerMeta.containerPort);
    if (Number.isInteger(detectedAppPort) && detectedAppPort > 0 && detectedAppPort !== service?.port && typeof (db.service as any)?.update === "function") {
      await (db.service as any).update({ where: { id: serviceId }, data: { port: detectedAppPort } }).catch(() => null);
      log(`[deploy] The app listens on port ${detectedAppPort}; saved as the service port`, "system");
    }

    await onDeploymentActive({
      deploymentId,
      serviceId,
      containerId,
      port: targetPort,
      driver,
      hosts: [...targetHostnames],
      isLocal: isLocalDriver,
      simulated: isSimulated,
      log: (line) => log(line, "system"),
    });
    await requestTunnelReload(`deploy:${deploymentId}:active`); // no-op unless a tunnel is configured; never throws

    // Artefact retention: keep the last-known-good tarball after ACTIVE so
    // redeploy/rollback works without a fresh upload. Deleting it here left
    // services FAILED on the next redeploy ("no uploaded artifact found").
    // Superseded artifacts are garbage-collected separately, never inline.
    if (service?.sourceType === "prebuilt-tarball" && (service as any).artifactKey) {
      log(`[tarball] artifact retained for rollback/redeploy: ${(service as any).artifactKey}`, "system");
    }
    log(`[syncbay] Deployment ${deploymentId} is ACTIVE and serving traffic 🚀`, "system");

    return { status: "ACTIVE", url: `https://${defaultUrl}`, port: targetPort, containerId };
  } catch (error: any) {
    log(`[error] Deployment failed: ${error.message}`, "stderr");
    logEventBus.recordError(deploymentId, error.message);

    // Another actor already settled this deployment (stuck timeout / cancel): keep
    // its status, errorMessage and routes instead of overwriting them here.
    if (await deploymentAlreadyTerminal(deploymentId)) throw error;

    await setInFlightRoutes("FAILED");

    await db.build.update({
      where: { id: buildId },
      data: { status: "FAILED", completedAt: new Date() },
    }).catch(() => null);

    await db.deployment.update({
      where: { id: deploymentId },
      data: { status: "FAILED", completedAt: new Date(), errorMessage: redactSecrets(String(error?.message || error)).slice(0, 4000) },
    }).catch(() => null);

    await onDeploymentFailed({ deploymentId, error: String(error?.message || error) });

    throw error;
  } finally {
    // Persist buffered log lines before a serverless invocation can be frozen.
    await logEventBus.flush();
  }
}
