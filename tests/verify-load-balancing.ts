/**
 * Verification: multi-runner load balancing.
 * Pool parsing, health scoring, least-load selection, circuit breaker,
 * bounded queue, LB dispatch failover + affinity, tenant /api affinity.
 */
import assert from "node:assert";
import {
  parseRunnerPool,
  scoreRunnerHealth,
  selectLeastLoaded,
  rankRunners,
  recordRunnerFailure,
  recordRunnerSuccess,
  breakerOpen,
  resetRunnerBreakers,
  BoundedQueue,
} from "../src/lib/orchestrator/runner-pool";
import { LoadBalancedWebhookDriver } from "../src/lib/orchestrator/runner-driver";
import { registerServiceRoute, resolveServiceRoute, clearServiceRoutes } from "../src/lib/edge/service-registry";

// Pool parsing: legacy + named pool + dedupe
assert.deepEqual(parseRunnerPool({ RUNNER_URL: "runner.syncbay.app" }).map((n) => [n.id, n.url]), [
  ["runner-1", "https://runner.syncbay.app"],
]);
const pool = parseRunnerPool({
  RUNNER_URLS: "eu-1@https://runner-eu.example, https://runner-us.example, eu-1@https://runner-eu.example",
  RUNNER_POOL_WEIGHTS: "2,1",
});
assert.equal(pool.length, 2);
assert.equal(pool[0].id, "eu-1");
assert.equal(pool[0].weight, 2);
assert.equal(pool[1].id, "runner-2");

// Scoring: saturated 1GiB host loses / is ineligible at critical RAM
const healthy = (over: any = {}) => ({
  online: true,
  status: "online" as const,
  latencyMs: 20,
  activeJobs: 0,
  resources: {
    ramTotalMb: 913, ramFreeMb: 600, ramUsedMb: 313, swapTotalMb: 2048, swapFreeMb: 2048, swapUsedMb: 0,
    cpus: 2, load1: 0.2, heapCapMb: 512,
    concurrency: { limit: 1, active: 0, waiting: 0 },
    builder: { name: "b", capsEnabled: true, memoryMb: 512, memorySwapMb: 1024, cpuLimit: 1.5, maxParallelism: 1, fingerprint: null },
  },
  ...over,
});
const idle = scoreRunnerHealth(healthy() as any);
const busy = scoreRunnerHealth(healthy({ activeJobs: 1, resources: { ...healthy().resources, load1: 9.78, ramFreeMb: 52, ramUsedMb: 861 } }) as any);
assert.equal(idle.eligible, true);
assert.equal(busy.eligible, false, "critically low RAM is ineligible");
assert.equal(scoreRunnerHealth({ online: false, status: "timeout" } as any).eligible, false);
assert.equal(scoreRunnerHealth(healthy({ outdated: true, version: "1.7.0" }) as any).eligible, false);

const ranked = rankRunners([
  { node: pool[0], health: healthy() as any, ...scoreRunnerHealth(healthy() as any, 2) },
  { node: pool[1], health: healthy({ activeJobs: 2 }) as any, ...scoreRunnerHealth(healthy({ activeJobs: 2 }) as any) },
]);
assert.equal(selectLeastLoaded(ranked)?.node.id, "eu-1");

// Circuit breaker
resetRunnerBreakers();
recordRunnerFailure("eu-1"); recordRunnerFailure("eu-1");
assert.equal(breakerOpen("eu-1"), false);
recordRunnerFailure("eu-1");
assert.equal(breakerOpen("eu-1"), true);
recordRunnerSuccess("eu-1");
assert.equal(breakerOpen("eu-1"), false);

// Bounded queue rejects beyond capacity
{
  const q = new BoundedQueue(1, 1);
  let release!: () => void;
  const first = q.run(() => new Promise<void>((r) => (release = r)));
  const second = q.run(async () => "second");
  await assert.rejects(q.run(async () => "third"), /queue full/);
  release();
  await first;
  assert.equal(await second, "second");
}

// LB dispatch: first runner refuses, failover to second; affinity remembered
{
  process.env.RUNNER_URLS = "a@https://a.example,b@https://b.example";
  const calls: string[] = [];
  const fetchFn = (async (input: any) => {
    const url = String(input);
    calls.push(url);
    if (url.startsWith("https://a.example/health") || url.startsWith("https://b.example/health")) {
      return new Response(JSON.stringify({ status: "ok", version: "1.11.4", activeJobs: 0 }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.startsWith("https://a.example/api/builds")) return new Response("down", { status: 503 });
    if (url.startsWith("https://b.example/api/builds")) {
      return new Response(JSON.stringify({ jobId: "job-1", status: "BUILDING" }), { status: 202, headers: { "content-type": "application/json" } });
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  // Health probes use global fetch; dispatch uses injected fetchFn.
  const realFetch = globalThis.fetch;
  globalThis.fetch = fetchFn;
  try {
    const driver = new LoadBalancedWebhookDriver(
      [
        { id: "a", url: "https://a.example", weight: 1 },
        { id: "b", url: "https://b.example", weight: 1 },
      ],
      "test-secret",
      { fetchFn }
    );
    const result = await driver.dispatchBuild({ deploymentId: "dep-1", buildId: "job-1", serviceId: "svc-1" } as any);
    assert.equal(result.metadata?.runnerId, "b", "dispatch failed over to healthy runner");
    assert.equal(result.metadata?.runnerUrl, "https://b.example");
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.RUNNER_URLS;
  }
}

// Tenant affinity: route carries its runner (edge sends /api/* there)
clearServiceRoutes();
registerServiceRoute("shop-production.syncbay.app", 10004, "ACTIVE", "http://127.0.0.1:10004", false, {
  runnerId: "b",
  runnerUrl: "https://b.example",
});
const route = await resolveServiceRoute("shop-production.syncbay.app");
assert.equal(route?.runnerId, "b");
assert.equal(route?.runnerUrl, "https://b.example");
assert.equal(route?.targetPort, 10004);

console.log("verify-load-balancing: all assertions passed");

// ─── Load serving: admission, priority, caps, replicas ──────────────────────
import {
  admissionDecision,
  buildMemoryCapMb,
  runtimeMemoryCapMb,
  deployPriority,
  planReplicas,
  PRIORITY_WEIGHT,
} from "../src/lib/orchestrator/runner-pool";

assert.equal(admissionDecision({ eligibleRunners: 0, totalRunners: 2, queueWaiting: 0, queueMax: 32 }).action, "reject");
assert.equal(admissionDecision({ eligibleRunners: 2, totalRunners: 2, queueWaiting: 0, queueMax: 32 }).action, "accept");
assert.equal(admissionDecision({ eligibleRunners: 1, totalRunners: 2, queueWaiting: 32, queueMax: 32 }).action, "reject");
assert.equal(
  admissionDecision({ eligibleRunners: 1, totalRunners: 2, queueWaiting: 32, queueMax: 32, priority: PRIORITY_WEIGHT.critical }).action,
  "queue"
);
assert.ok(deployPriority({ prebuilt: true }) > deployPriority({ environment: "production" }));
assert.ok(deployPriority({ environment: "production" }) > deployPriority({ environment: "preview" }));
assert.equal(buildMemoryCapMb(52), 256);
assert.equal(buildMemoryCapMb(913), 456);
assert.equal(runtimeMemoryCapMb(1024, 913), 547);
{
  const plan = planReplicas(3, ranked);
  assert.equal(plan.placements.length, 3);
  assert.equal(plan.degraded, false);
  const degraded = planReplicas(3, ranked.slice(0, 1));
  assert.equal(degraded.placements.length, 3, "replicas still placed, spread limited");
}
console.log("verify-load-balancing: load-serving assertions passed");
