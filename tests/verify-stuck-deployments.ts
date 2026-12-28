/**
 * Verification: stuck-deployment timeout/recovery, runner env normalisation,
 * runner health probe, and wildcard proxy answers.
 *
 * 1. BUILDING/DEPLOYING/QUEUED with no log/heartbeat progress >10 min ⇒ FAILED
 *    with a persisted errorMessage; previous ACTIVE deployment + route preserved.
 * 2. Recent log progress ⇒ untouched; >30 min in flight ⇒ FAILED even with logs.
 * 3. Recovery's own resume-cycle lines (Resuming…, allocation, env injection,
 *    driver/enqueued/hand-off preamble) do not count as progress, so a hung
 *    runner job resumed every poll budget still fails as stuck.
 * 4. maybeFailStuckDeployments() is throttled/coalesced (opportunistic reads).
 * 5. recoverStaleDeployments() fails stuck deployments instead of resuming them,
 *    and an exhausted pull lease fails the deployment, not only its job.
 * 6. RUNNER_DRIVER=ec2 ⇒ webhook (warning), unknown ⇒ loud problem/throw;
 *    RUNNER_FALLBACK=amplify ⇒ local fallback off; serverless default off.
 * 7. checkRunnerHealth(): timeout status + short budget, 404 wildcard hint.
 * 8. proxy: unknown *.syncbay.app ⇒ graceful 404; runner.syncbay.app reaching
 *    the control plane ⇒ 503 DNS-misroute diagnosis; multi-label ⇒ 404.
 */

import assert from "node:assert";
import * as http from "node:http";
import { NextRequest } from "next/server";

// Clean runner/edge env before importing modules that read it at call time.
for (const k of [
  "RUNNER_DRIVER", "RUNNER_URL", "RUNNER_SECRET", "RUNNER_WEBHOOK_SECRET", "SYNCBAY_WEBHOOK_SECRET",
  "RUNNER_FALLBACK", "RUNNER_FALLBACK_LOCAL", "RUNNER_FORCE_LOCAL", "RUNNER_FORCE_REMOTE",
  "RUNNER_QUEUE_MODE", "RUNNER_HEALTH_TIMEOUT_MS", "VERCEL", "AWS_LAMBDA_FUNCTION_NAME",
  "DATABASE_URL", "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "PLATFORM_REDIS_URL",
  "DEPLOY_STUCK_TIMEOUT_MS", "DEPLOY_MAX_DURATION_MS",
]) delete process.env[k];
process.env.NODE_ENV = "test";

const MIN = 60_000;
const now = new Date("2026-12-25T12:00:00Z");
const ago = (ms: number) => new Date(now.getTime() - ms);

// ─── In-memory fake Prisma client (subset recovery.ts uses) ───────────────────

interface Row { [k: string]: any }

function matches(row: Row, where: any): boolean {
  if (!where) return true;
  for (const [key, cond] of Object.entries<any>(where)) {
    if (key === "OR") { if (!cond.some((c: any) => matches(row, c))) return false; continue; }
    if (key === "NOT") { if (matches(row, cond)) return false; continue; }
    if (key === "job") { if (cond?.is === null && row.job) return false; continue; }
    if (key === "deployment") { if (!matches(row.deployment || {}, cond)) return false; continue; }
    const value = row[key];
    if (cond && typeof cond === "object" && !(cond instanceof Date)) {
      if ("in" in cond && !cond.in.includes(value)) return false;
      if ("notIn" in cond && cond.notIn.includes(value)) return false;
      if ("not" in cond && value === cond.not) return false;
      if ("lt" in cond && !(new Date(value).getTime() < new Date(cond.lt).getTime())) return false;
      if ("gt" in cond && !(new Date(value).getTime() > new Date(cond.gt).getTime())) return false;
      if ("startsWith" in cond && !(typeof value === "string" && value.startsWith(cond.startsWith))) return false;
    } else if (value !== cond) return false;
  }
  return true;
}

function makeClient(seed: { deployments?: Row[]; builds?: Row[]; jobs?: Row[]; services?: Row[]; logs?: Row[] }) {
  const deployments = seed.deployments || [];
  const builds = seed.builds || [];
  const jobs = seed.jobs || [];
  const services = seed.services || [];
  const logs = seed.logs || [];
  for (const d of deployments) d.job = jobs.find((j) => j.deploymentId === d.id) || null;
  for (const j of jobs) j.deployment = deployments.find((d) => d.id === j.deploymentId) || null;
  const calls = { deploymentFindMany: 0 };
  const updateMany = (rows: Row[]) => async ({ where, data }: any) => {
    let count = 0;
    for (const row of rows) if (matches(row, where)) { Object.assign(row, data); count++; }
    return { count };
  };
  const client: any = {
    calls,
    deployment: {
      findMany: async ({ where, take, orderBy }: any) => {
        calls.deploymentFindMany++;
        const rows = deployments.filter((d) => matches(d, where));
        if (orderBy?.createdAt) rows.sort((a, b) => (orderBy.createdAt === "desc" ? 1 : -1) * (+new Date(b.createdAt) - +new Date(a.createdAt)));
        return rows.slice(0, take ?? 50);
      },
      findUnique: async ({ where }: any) => deployments.find((d) => d.id === where.id) || null,
      findFirst: async ({ where }: any) => {
        const { id: _id, ...rest } = where || {};
        return (
          deployments
            .filter((d) => matches(d, rest) && d.id !== where.id?.not)
            .sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt))[0] || null
        );
      },
      updateMany: updateMany(deployments),
      update: async ({ where, data }: any) => Object.assign(deployments.find((d) => d.id === where.id), data),
    },
    build: { updateMany: updateMany(builds) },
    deploymentJob: {
      findMany: async ({ where, take }: any) => jobs.filter((j) => matches(j, where)).slice(0, take ?? 50),
      updateMany: updateMany(jobs),
      update: async ({ where, data }: any) => {
        const job = jobs.find((j) => j.id === where.id);
        for (const [k, v] of Object.entries<any>(data)) job[k] = v?.increment ? (job[k] || 0) + v.increment : v;
        return job;
      },
    },
    service: { findUnique: async ({ where }: any) => services.find((s) => s.id === where.id) || null },
    deploymentLog: {
      findFirst: async ({ where }: any) =>
        logs
          .filter((l) => matches(l, where))
          .sort((a, b) => +new Date(b.ts) - +new Date(a.ts))[0] || null,
      findMany: async ({ where, take }: any) =>
        logs
          .filter((l) => matches(l, where))
          .sort((a, b) => +new Date(b.ts) - +new Date(a.ts))
          .slice(0, take ?? 50),
    },
  };
  return { client, deployments, builds, jobs };
}

const serviceRow = {
  id: "svc_web",
  name: "web",
  environment: { name: "production" },
  domains: [{ hostname: "web-production.syncbay.app", isGenerated: true }],
};

async function main() {
  const { failStuckDeployments, maybeFailStuckDeployments, recoverStaleDeployments, isOrchestratorCycleLogLine } =
    await import("../src/lib/orchestrator/recovery");
  // Cycle-line classification: control-plane preamble is not progress; runner output is.
  for (const line of [
    "[syncbay] Resuming deployment for service svc_web (runner job r7)",
    "[build] Status updated to BUILDING",
    "[syncbay] Awaiting runner allocation...",
    "[env] Injected 0 environment variables into runtime container",
    "[runner] Executing deployment via WEBHOOK runner driver...",
    "[runner] Build job r7 enqueued/running. Awaiting completion...",
    "[runner] Build job r7 still BUILDING; handing off to the recovery sweep",
  ]) assert.strictEqual(isOrchestratorCycleLogLine(line), true, `cycle line: ${line}`);
  for (const line of [
    "[pipeline] Initiating automated build pipeline for job r7 (Service: web)",
    "[runner] Build job r7 accepted by runner daemon",
    "[build] compiling",
    "npm run build",
  ]) assert.strictEqual(isOrchestratorCycleLogLine(line), false, `progress line: ${line}`);
  const { normalizeRunnerDriver, getRunnerConfigStatus, runnerFallbackLocalEnabled, checkRunnerHealth } =
    await import("../src/lib/orchestrator/runner-config");
  const { getRunnerDriver } = await import("../src/lib/orchestrator/runner-driver");
  const { getServiceRoute, clearServiceRoutes } = await import("../src/lib/edge/service-registry");
  const { proxy } = await import("../src/proxy");
  const ok = (msg: string) => console.log(`  ✔ ${msg}`);

  console.log("\n[1] Stuck timeout: no-progress, hard cap, progress preserved, ACTIVE kept");
  {
    clearServiceRoutes();
    const { client, deployments, builds, jobs } = makeClient({
      services: [serviceRow],
      deployments: [
        { id: "dep_live", serviceId: "svc_web", buildId: "b0", status: "ACTIVE", assignedPort: 10001, runnerDriver: "webhook", createdAt: ago(60 * MIN), startedAt: ago(60 * MIN) },
        { id: "dep_stuck", serviceId: "svc_web", buildId: "b1", status: "DEPLOYING", createdAt: ago(29 * MIN), startedAt: ago(29 * MIN) },
        { id: "dep_progress", serviceId: "svc_web", buildId: "b2", status: "BUILDING", createdAt: ago(15 * MIN), startedAt: ago(15 * MIN) },
        { id: "dep_hardcap", serviceId: "svc_web", buildId: "b3", status: "DEPLOYING", createdAt: ago(35 * MIN), startedAt: ago(35 * MIN) },
        { id: "dep_queued", serviceId: "svc_web", buildId: "b4", status: "QUEUED", createdAt: ago(11 * MIN), startedAt: null },
        { id: "dep_fresh", serviceId: "svc_web", buildId: "b5", status: "DEPLOYING", createdAt: ago(5 * MIN), startedAt: ago(5 * MIN) },
        { id: "dep_resume_only", serviceId: "svc_web", buildId: "b6", status: "DEPLOYING", createdAt: ago(20 * MIN), startedAt: ago(20 * MIN) },
        // Regression: hung webhook runner job resumed every poll budget. Its only
        // recent lines are the control-plane resume preamble; none is progress.
        { id: "dep_resume_loop", serviceId: "svc_web", buildId: "b7", status: "DEPLOYING", createdAt: ago(20 * MIN), startedAt: ago(20 * MIN) },
      ],
      builds: ["b1", "b2", "b3", "b4", "b6", "b7"].map((id) => ({ id, status: "RUNNING" })),
      jobs: [
        { id: "j1", deploymentId: "dep_stuck", buildId: "b1", serviceId: "svc_web", kind: "deploy", mode: "push", status: "RUNNING", driverType: "webhook", runnerJobId: "r1", payload: { secret: "x" }, heartbeatAt: null, startedAt: ago(29 * MIN), attempts: 0, maxAttempts: 3 },
        { id: "j6", deploymentId: "dep_resume_only", buildId: "b6", serviceId: "svc_web", kind: "deploy", mode: "push", status: "RUNNING", driverType: "webhook", runnerJobId: "r6", payload: null, heartbeatAt: null, startedAt: ago(20 * MIN), attempts: 0, maxAttempts: 3 },
        { id: "j7", deploymentId: "dep_resume_loop", buildId: "b7", serviceId: "svc_web", kind: "deploy", mode: "push", status: "RUNNING", driverType: "webhook", runnerJobId: "r7", payload: null, heartbeatAt: ago(20 * MIN), startedAt: ago(20 * MIN), attempts: 0, maxAttempts: 3 },
      ],
      logs: [
        { deploymentId: "dep_stuck", line: "[build] cloning", ts: ago(29 * MIN) },
        { deploymentId: "dep_progress", line: "[build] compiling", ts: ago(1 * MIN) },
        { deploymentId: "dep_hardcap", line: "[build] still going", ts: ago(1 * MIN) },
        { deploymentId: "dep_resume_only", line: "[build] cloning", ts: ago(20 * MIN) },
        { deploymentId: "dep_resume_only", line: "[syncbay] Resuming deployment for service svc_web (runner job r6)", ts: ago(1 * MIN) },
        { deploymentId: "dep_resume_loop", line: "[pipeline] Initiating automated build pipeline for job r7 (Service: web)", ts: ago(20 * MIN) },
        { deploymentId: "dep_resume_loop", line: "[runner] Build job r7 still BUILDING; handing off to the recovery sweep", ts: ago(6 * MIN) },
        { deploymentId: "dep_resume_loop", line: "[syncbay] Resuming deployment for service svc_web (runner job r7)", ts: ago(5 * MIN) },
        { deploymentId: "dep_resume_loop", line: "[build] Status updated to BUILDING", ts: ago(5 * MIN) },
        { deploymentId: "dep_resume_loop", line: "[syncbay] Awaiting runner allocation...", ts: ago(5 * MIN) },
        { deploymentId: "dep_resume_loop", line: "[env] Injected 0 environment variables into runtime container", ts: ago(5 * MIN) },
        { deploymentId: "dep_resume_loop", line: "[runner] Executing deployment via WEBHOOK runner driver...", ts: ago(5 * MIN) },
        { deploymentId: "dep_resume_loop", line: "[runner] Build job r7 enqueued/running. Awaiting completion...", ts: ago(5 * MIN) },
        { deploymentId: "dep_resume_loop", line: "[runner] Build job r7 still BUILDING; handing off to the recovery sweep", ts: ago(1 * MIN) },
      ],
    });
    const { failed, errors } = await failStuckDeployments({ client, now });
    assert.deepStrictEqual(errors, []);
    assert.deepStrictEqual(
      [...failed].sort(),
      ["dep_hardcap", "dep_queued", "dep_resume_loop", "dep_resume_only", "dep_stuck"],
      `stuck set, got ${failed}`
    );
    assert.match(
      deployments.find((d) => d.id === "dep_resume_loop")!.errorMessage,
      /timed out: no build log or runner heartbeat progress for 20 min/,
      "resume-cycle preamble lines do not reset the stuck clock"
    );
    const byId = Object.fromEntries(deployments.map((d) => [d.id, d]));
    assert.strictEqual(byId.dep_stuck.status, "FAILED");
    assert.match(byId.dep_stuck.errorMessage, /timed out: no build log or runner heartbeat progress for 29 min/);
    assert.strictEqual(byId.dep_stuck.completedAt.getTime(), now.getTime());
    assert.match(byId.dep_hardcap.errorMessage, /still DEPLOYING after 35 min \(limit 30 min\)/);
    assert.strictEqual(byId.dep_progress.status, "BUILDING", "recent log progress is not stuck");
    assert.strictEqual(byId.dep_fresh.status, "DEPLOYING", "young deployment untouched");
    assert.strictEqual(byId.dep_live.status, "ACTIVE", "previous ACTIVE preserved");
    assert.strictEqual(builds.find((b) => b.id === "b1")!.status, "FAILED");
    const job = jobs.find((j) => j.id === "j1")!;
    assert.strictEqual(job.status, "FAILED");
    assert.strictEqual(job.payload, null, "payload (env secrets) cleared");
    const route = getServiceRoute("web-production.syncbay.app");
    assert.strictEqual(route?.status, "ACTIVE", "route restored to live version");
    assert.strictEqual(route?.targetPort, 10001);
    ok("29-min DEPLOYING failed with errorMessage; progress/fresh/live untouched; route → previous ACTIVE");
  }

  console.log("\n[2] Opportunistic sweep is throttled");
  {
    const { client } = makeClient({ deployments: [] });
    await maybeFailStuckDeployments({ client, now, throttleMs: 30_000 });
    const afterFirst = client.calls.deploymentFindMany;
    assert.ok(afterFirst > 0, "first call sweeps");
    await maybeFailStuckDeployments({ client, now: new Date(now.getTime() + 5_000), throttleMs: 30_000 });
    assert.strictEqual(client.calls.deploymentFindMany, afterFirst, "second call inside throttle is a no-op");
    await maybeFailStuckDeployments({ client, now: new Date(now.getTime() + 31_000), throttleMs: 30_000 });
    assert.ok(client.calls.deploymentFindMany > afterFirst, "call after throttle sweeps again");
    ok("maybeFailStuckDeployments throttles to one sweep per window");
  }

  console.log("\n[3] Recovery: stuck not resumed; exhausted pull lease fails deployment");
  {
    const { client, deployments } = makeClient({
      services: [serviceRow],
      deployments: [
        { id: "dep_stuck2", serviceId: "svc_web", buildId: "b1", status: "DEPLOYING", createdAt: ago(29 * MIN), startedAt: ago(29 * MIN) },
        { id: "dep_pull", serviceId: "svc_other", buildId: "b2", status: "BUILDING", createdAt: ago(5 * MIN), startedAt: ago(5 * MIN) },
      ],
      builds: [{ id: "b1", status: "RUNNING" }, { id: "b2", status: "RUNNING" }],
      jobs: [
        { id: "j1", deploymentId: "dep_stuck2", buildId: "b1", serviceId: "svc_web", kind: "deploy", mode: "push", status: "RUNNING", driverType: "webhook", runnerJobId: "r1", orchestratorLeaseUntil: ago(MIN), updatedAt: ago(2 * MIN), createdAt: ago(29 * MIN), startedAt: ago(29 * MIN), heartbeatAt: null, attempts: 0, maxAttempts: 3, options: {} },
        { id: "j2", deploymentId: "dep_pull", buildId: "b2", serviceId: "svc_web", kind: "deploy", mode: "pull", status: "RUNNING", driverType: "queue", leaseOwner: "dead", leaseExpiresAt: ago(MIN), orchestratorLeaseUntil: new Date(now.getTime() + MIN), updatedAt: ago(MIN), createdAt: ago(5 * MIN), startedAt: ago(5 * MIN), heartbeatAt: ago(2 * MIN), attempts: 3, maxAttempts: 3, options: {} },
      ],
      logs: [{ deploymentId: "dep_stuck2", line: "[build] cloning", ts: ago(29 * MIN) }],
    });
    const executed: string[] = [];
    const report = await recoverStaleDeployments({
      client,
      now,
      execute: (async (id: string) => { executed.push(id); return { status: "ACTIVE" }; }) as any,
    });
    assert.deepStrictEqual(report.timedOut, ["dep_stuck2"]);
    assert.ok(report.failed.includes("dep_pull"), "exhausted pull lease fails deployment");
    assert.deepStrictEqual(executed, [], "stuck deployment is not resumed");
    const byId = Object.fromEntries(deployments.map((d) => [d.id, d]));
    assert.strictEqual(byId.dep_pull.status, "FAILED");
    assert.match(byId.dep_pull.errorMessage, /Runner lease expired after 3 attempt/);
    ok("stuck ⇒ FAILED not resumed; exhausted pull lease ⇒ deployment FAILED with reason");
  }

  console.log("\n[4] Env normalisation: ec2/amplify aliases, unknown driver, fallback defaults");
  {
    assert.deepStrictEqual(normalizeRunnerDriver(" EC2 "), { driver: "webhook", raw: "ec2", alias: true, unknown: false });
    assert.strictEqual(normalizeRunnerDriver("pull").driver, "queue");
    assert.strictEqual(normalizeRunnerDriver("banana").unknown, true);
    assert.strictEqual(normalizeRunnerDriver("").driver, null);

    Object.assign(process.env, {
      NODE_ENV: "production", VERCEL: "1",
      RUNNER_DRIVER: "ec2", RUNNER_URL: "https://runner.syncbay.app", RUNNER_SECRET: "test-secret",
      RUNNER_FALLBACK: "amplify",
    });
    delete process.env.RUNNER_FALLBACK_LOCAL;
    const status = getRunnerConfigStatus();
    assert.strictEqual(status.mode, "webhook", "RUNNER_DRIVER=ec2 selects webhook");
    assert.strictEqual(status.configuredDriver, "ec2");
    assert.strictEqual(status.problem, undefined);
    assert.ok(status.warnings.some((w) => w.includes("RUNNER_DRIVER=ec2 is treated as RUNNER_DRIVER=webhook")), status.warnings.join(";"));
    assert.ok(status.warnings.some((w) => w.includes("RUNNER_FALLBACK=amplify")), status.warnings.join(";"));
    assert.strictEqual(runnerFallbackLocalEnabled(), false, "RUNNER_FALLBACK=amplify disables local fallback");
    assert.strictEqual(getRunnerDriver().type, "webhook");

    process.env.RUNNER_DRIVER = "banana";
    const bad = getRunnerConfigStatus();
    assert.match(bad.problem || "", /RUNNER_DRIVER=banana .* is not a known runner driver/);
    assert.throws(() => getRunnerDriver(), /not a known runner driver/);

    // Fallback defaults: serverless/production off, dev on, explicit wins.
    assert.strictEqual(runnerFallbackLocalEnabled({ VERCEL: "1" } as any), false);
    assert.strictEqual(runnerFallbackLocalEnabled({ NODE_ENV: "production" } as any), false);
    assert.strictEqual(runnerFallbackLocalEnabled({ NODE_ENV: "development" } as any), true);
    assert.strictEqual(runnerFallbackLocalEnabled({ VERCEL: "1", RUNNER_FALLBACK_LOCAL: "true" } as any), true);
    assert.strictEqual(runnerFallbackLocalEnabled({ RUNNER_FALLBACK: "local" } as any), true);
    assert.strictEqual(runnerFallbackLocalEnabled({ RUNNER_FALLBACK: "none" } as any), false);
    ok("ec2⇒webhook+warning, unknown⇒problem/throw, amplify⇒fallback off, prod default off");
  }

  console.log("\n[5] Runner health probe: timeout budget + wildcard 404 hint");
  {
    const hang = http.createServer(() => { /* never answers */ });
    const notFound = http.createServer((_req, res) => { res.writeHead(404); res.end("nope"); });
    await Promise.all([
      new Promise<void>((r) => hang.listen(0, "127.0.0.1", r)),
      new Promise<void>((r) => notFound.listen(0, "127.0.0.1", r)),
    ]);
    try {
      process.env.RUNNER_DRIVER = "webhook";
      process.env.RUNNER_HEALTH_TIMEOUT_MS = "500";
      process.env.RUNNER_URL = `http://127.0.0.1:${(hang.address() as any).port}`;
      const started = Date.now();
      const timedOut = await checkRunnerHealth();
      assert.strictEqual(timedOut.online, false);
      assert.strictEqual(timedOut.status, "timeout");
      assert.ok(Date.now() - started < 2_000, "probe respects its short budget");
      process.env.RUNNER_URL = `http://127.0.0.1:${(notFound.address() as any).port}`;
      const wrong = await checkRunnerHealth();
      assert.strictEqual(wrong.status, "offline");
      assert.match(wrong.error || "", /wildcard/);
      ok("hung runner ⇒ status=timeout within budget; 404 ⇒ wildcard-capture hint");
    } finally {
      hang.closeAllConnections?.();
      notFound.closeAllConnections?.();
      hang.close();
      notFound.close();
    }
  }

  console.log("\n[6] Wildcard proxy: unknown/reserved/multi-label platform hosts");
  {
    for (const k of ["RUNNER_DRIVER", "RUNNER_URL", "RUNNER_SECRET", "RUNNER_FALLBACK", "VERCEL", "DATABASE_URL"]) delete process.env[k];
    process.env.NODE_ENV = "test";
    clearServiceRoutes();
    const req = (host: string, path = "/", accept = "text/html") =>
      new NextRequest(`http://${host}${path}`, { headers: { host, accept } });

    const unknown = await proxy(req("nope-not-a-service.syncbay.app"));
    assert.strictEqual(unknown.status, 404);
    assert.strictEqual(unknown.headers.get("x-syncbay-edge"), "unknown-service");
    assert.match(await unknown.text(), /No Syncbay service is deployed/);

    const unknownJson = await proxy(req("nope-not-a-service.syncbay.app", "/", "application/json"));
    assert.strictEqual(unknownJson.status, 404);
    assert.strictEqual((await unknownJson.json()).error, "Service not found");

    const runner = await proxy(req("runner.syncbay.app", "/health", "application/json"));
    assert.strictEqual(runner.status, 503);
    assert.strictEqual(runner.headers.get("x-syncbay-edge"), "reserved-host");
    assert.match((await runner.json()).message, /explicit DNS record/);

    const multi = await proxy(req("a.b.syncbay.app"));
    assert.strictEqual(multi.status, 404, "multi-label platform host is never a service");

    const control = await proxy(req("www.syncbay.app", "/dashboard"));
    assert.strictEqual(control.headers.get("x-middleware-rewrite"), null, "control plane passes through");
    ok("unknown⇒404 graceful, runner misroute⇒503 diagnosis, multi-label⇒404, www passes");
  }

  console.log("\n[7] Duplicate in-flight dedupe + in-flight supersede + orphan resume + cron auth");
  {
    const { supersedeDuplicateInFlight } = await import("../src/lib/orchestrator/recovery");
    const { cancelSupersededDeployments } = await import("../src/lib/orchestrator/job-queue");
    const { client, deployments, jobs } = makeClient({
      services: [serviceRow],
      deployments: [
        { id: "dep_old", serviceId: "svc_web", buildId: "b1", status: "DEPLOYING", createdAt: ago(35 * MIN), startedAt: ago(35 * MIN) },
        { id: "dep_mid", serviceId: "svc_web", buildId: "b2", status: "DEPLOYING", createdAt: ago(12 * MIN), startedAt: ago(12 * MIN) },
        { id: "dep_new", serviceId: "svc_web", buildId: "b3", status: "DEPLOYING", createdAt: ago(2 * MIN), startedAt: ago(2 * MIN) },
      ],
      builds: ["b1", "b2", "b3"].map((id) => ({ id, status: "RUNNING" })),
      jobs: [
        { id: "j1", deploymentId: "dep_old", kind: "deploy", mode: "push", status: "RUNNING", driverType: "webhook", runnerJobId: "r1", attempts: 0, maxAttempts: 3 },
        { id: "j2", deploymentId: "dep_mid", kind: "deploy", mode: "push", status: "RUNNING", driverType: "webhook", runnerJobId: "r2", attempts: 0, maxAttempts: 3 },
      ],
    });
    const { superseded } = await supersedeDuplicateInFlight({ client, now });
    assert.deepStrictEqual([...superseded].sort(), ["dep_mid", "dep_old"]);
    const byId = Object.fromEntries(deployments.map((d) => [d.id, d]));
    assert.strictEqual(byId.dep_new.status, "DEPLOYING", "newest in-flight kept");
    assert.strictEqual(byId.dep_old.status, "SUPERSEDED");
    assert.strictEqual(jobs.find((j) => j.id === "j1")!.status, "CANCELLED");

    // Scheduling a newer deploy supersedes a BUILDING one and returns its runner job to stop.
    const second = makeClient({
      deployments: [
        { id: "dep_building", serviceId: "svc_web", buildId: "b1", status: "BUILDING", createdAt: ago(5 * MIN) },
        { id: "dep_keep", serviceId: "svc_web", buildId: "b2", status: "QUEUED", createdAt: ago(0) },
      ],
      jobs: [{ id: "j1", deploymentId: "dep_building", kind: "deploy", mode: "push", status: "RUNNING", driverType: "webhook", runnerJobId: "r-build", attempts: 0, maxAttempts: 3 }],
    });
    const stopped = await cancelSupersededDeployments("svc_web", "dep_keep", second.client);
    assert.deepStrictEqual(stopped, [{ id: "dep_building", status: "BUILDING", runnerJobId: "r-build", driverType: "webhook" }]);
    assert.strictEqual(second.deployments[0].status, "SUPERSEDED");

    // Orphan with lapsed lease resumes immediately (no updatedAt grace delay).
    const third = makeClient({
      services: [serviceRow],
      deployments: [{ id: "dep_orphan", serviceId: "svc_web", buildId: "b1", status: "DEPLOYING", createdAt: ago(3 * MIN), startedAt: ago(3 * MIN) }],
      jobs: [{ id: "j1", deploymentId: "dep_orphan", buildId: "b1", serviceId: "svc_web", kind: "deploy", mode: "push", status: "RUNNING", driverType: "webhook", runnerJobId: "r1", orchestratorLeaseUntil: null, updatedAt: ago(5_000), createdAt: ago(3 * MIN), startedAt: ago(3 * MIN), heartbeatAt: ago(MIN), attempts: 0, maxAttempts: 3, options: {} }],
      logs: [{ deploymentId: "dep_orphan", line: "[build] compiling", ts: ago(MIN) }],
    });
    const executed: string[] = [];
    const report = await recoverStaleDeployments({ client: third.client, now, execute: (async (id: string) => { executed.push(id); return { status: "ACTIVE" }; }) as any });
    assert.deepStrictEqual(report.resumed, ["dep_orphan"]);
    assert.deepStrictEqual(executed, ["dep_orphan"]);

    // Cron auth accepts the runner secret (runner daemon is the per-minute caller).
    process.env.CRON_SECRET = "cron-secret";
    process.env.RUNNER_SECRET = "runner-secret";
    const { isAuthorizedCronRequest } = await import("../src/lib/crons/cron-auth");
    assert.strictEqual(isAuthorizedCronRequest(new Headers({ authorization: "Bearer runner-secret" })), true);
    assert.strictEqual(isAuthorizedCronRequest(new Headers({ authorization: "Bearer cron-secret" })), true);
    assert.strictEqual(isAuthorizedCronRequest(new Headers({ authorization: "Bearer nope" })), false);
    delete process.env.CRON_SECRET;
    delete process.env.RUNNER_SECRET;
    ok("duplicates superseded (newest kept), BUILDING superseded with runner job, orphan resumed, runner-secret cron auth");
  }

  console.log("\n🎉 ALL STUCK-DEPLOYMENT CHECKS PASSED");
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error("❌ TEST RUN FAILED:", err);
    process.exit(1);
  }
);
