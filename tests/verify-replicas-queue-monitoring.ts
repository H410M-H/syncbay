/**
 * Verification: prebuilt replicas, priority dispatch queue, pool monitoring.
 */
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { clampReplicas, parseReplicaPorts, replicaUpstreams, MAX_REPLICAS } from "../src/lib/replicas";
import { BoundedQueue } from "../src/lib/orchestrator/runner-pool";
import { summarizeRunnerMonitoring } from "../src/lib/orchestrator/monitoring";
import { registerServiceRoute, resolveServiceRoute, clearServiceRoutes } from "../src/lib/edge/service-registry";

async function main() {

  // Replica clamping: prebuilt only, 1..MAX
  assert.equal(clampReplicas(3, "prebuilt-image"), 3);
  assert.equal(clampReplicas(3, "prebuilt-tarball"), 3);
  assert.equal(clampReplicas(3, "github"), 1, "source builds stay single-instance");
  assert.equal(clampReplicas(99, "prebuilt-image"), MAX_REPLICAS);
  assert.equal(clampReplicas(0, "prebuilt-image"), 1);
  assert.equal(clampReplicas("x", "prebuilt-image"), 1);

  // Upstreams: dedupe, validity, affinity carried
  const ups = replicaUpstreams([3001, 3002, 3002, -1, 70000], { runnerId: "eu-1", runnerUrl: "https://r.example" });
  assert.deepEqual(ups.map((u) => u.targetPort), [3001, 3002]);
  assert.equal(ups[0].runnerId, "eu-1");
  assert.equal(ups[0].upstreamUrl, "http://127.0.0.1:3001");
  assert.deepEqual(parseReplicaPorts("[3002,3003]"), [3002, 3003]);
  assert.deepEqual(parseReplicaPorts("3002,3003"), [3002, 3003]);
  assert.deepEqual(parseReplicaPorts(undefined), []);

  // Edge registry carries replica upstreams for proxy balancing
  clearServiceRoutes();
  registerServiceRoute("app.syncbay.app", 3001, "ACTIVE", "http://127.0.0.1:3001", false, {
    runnerId: "eu-1",
    runnerUrl: "https://r.example",
    upstreams: ups,
  });
  const route = await resolveServiceRoute("app.syncbay.app");
  assert.equal(route?.upstreams?.length, 2);

  // Priority queue: prebuilt (priority 10) jumps a queued source build
  {
    const q = new BoundedQueue(1, 4);
    const order: string[] = [];
    let release!: () => void;
    const first = q.run(async () => { await new Promise<void>((r) => (release = r)); order.push("first"); });
    const source = q.run(async () => { order.push("source"); });
    const prebuilt = q.run(async () => { order.push("prebuilt"); }, { priority: 10 });
    assert.equal(q.snapshot().waiting, 2);
    release();
    await Promise.all([first, source, prebuilt]);
    assert.deepEqual(order, ["first", "prebuilt", "source"]);
    const snap = q.snapshot();
    assert.equal(snap.completed, 3);
    assert.equal(snap.enqueued, 3);
    assert.equal(snap.rejected, 0);
    assert.ok(snap.maxWaitMs >= 0 && snap.oldestWaitingMs === 0);
  }

  // Queue rejection counted
  {
    const q = new BoundedQueue(1, 0);
    let release!: () => void;
    const first = q.run(() => new Promise<void>((r) => (release = r)));
    await assert.rejects(q.run(async () => "x"), /queue full/);
    assert.equal(q.snapshot().rejected, 1);
    release();
    await first;
  }

  // Monitoring summary: measured values, breaker, queue passthrough
  {
    const ranked: any[] = [
      { node: { id: "a", url: "https://a.example", weight: 1 }, health: { online: true, version: "1.11.7", activeJobs: 1, resources: { ramFreeMb: 2000, ramTotalMb: 3848, load1: 0.5 } }, score: 12.34, eligible: true },
      { node: { id: "b", url: "https://b.example", weight: 1 }, health: { online: false }, score: Infinity, eligible: false, reason: "offline" },
    ];
    const m = summarizeRunnerMonitoring(ranked, new BoundedQueue(4, 32).snapshot(), (id) => id === "b");
    assert.equal(m.online, 1);
    assert.equal(m.eligible, 1);
    assert.equal(m.nodes[0].score, 12.3);
    assert.equal(m.nodes[0].ramFreeMb, 2000);
    assert.equal(m.nodes[1].score, null);
    assert.equal(m.nodes[1].breakerOpen, true);
    assert.equal(m.queue.maxConcurrent, 4);
  }

  // Wiring: engine, resolve, runner pipeline, admin monitoring
  const read = (p: string) => readFileSync(p, "utf8");
  assert.match(read("src/lib/orchestrator/engine.ts"), /replicas: clampReplicas/);
  assert.match(read("src/lib/orchestrator/engine.ts"), /upstreams: replicaUpstreams/);
  assert.match(read("src/lib/edge/resolve.ts"), /replicaUpstreams\(\[targetPort/);
  assert.match(read("runner/src/pipeline.ts"), /\[replicas\] replica/);
  assert.match(read("runner/src/pipeline.ts"), /options\.volumes\?\.length/);
  assert.match(read("src/lib/orchestrator/runner-driver.ts"), /priority: params\.prebuiltImage \|\| params\.prebuiltTarball \? 10 : 0/);
  assert.match(read("src/server/routers/admin.ts"), /summarizeRunnerMonitoring/);
  assert.match(read("prisma/schema.prisma"), /replicaPorts\s+Int\[\]/);

  console.log("replicas/queue/monitoring verify passed");
}
main().catch((err) => { console.error(err); process.exit(1); });
