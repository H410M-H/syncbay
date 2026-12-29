import { test } from "node:test";
import assert from "node:assert/strict";
import { hostResources, parseMeminfoSwap } from "../src/health-resources.ts";

const GB = 1024 ** 3;
const meminfo = "MemTotal:        1048576 kB\nSwapTotal:       2097152 kB\nSwapFree:        1048576 kB\n";

test("parseMeminfoSwap reads swap totals, nulls when absent", () => {
  assert.deepEqual(parseMeminfoSwap(meminfo), { swapTotalMb: 2048, swapFreeMb: 1024 });
  assert.deepEqual(parseMeminfoSwap("MemTotal: 1 kB\n"), { swapTotalMb: null, swapFreeMb: null });
});

test("micro host snapshot exposes RAM/swap/heap/concurrency/builder limits", () => {
  const snap = hostResources({
    heapCapMb: 512,
    concurrency: { limit: 1, active: 1, waiting: 2 },
    env: {},
    totalMemBytes: 1 * GB,
    freeMemBytes: 256 * 1024 ** 2,
    cpus: 2,
    load1: 1.234,
    meminfoText: meminfo,
  });
  assert.equal(snap.ramTotalMb, 1024);
  assert.equal(snap.ramFreeMb, 256);
  assert.equal(snap.ramUsedMb, 768);
  assert.equal(snap.swapTotalMb, 2048);
  assert.equal(snap.swapUsedMb, 1024);
  assert.equal(snap.heapCapMb, 512);
  assert.deepEqual(snap.concurrency, { limit: 1, active: 1, waiting: 2 });
  assert.equal(snap.builder.capsEnabled, true);
  assert.equal(snap.builder.memoryMb, 768);
  assert.equal(snap.builder.memorySwapMb, 1536);
  assert.equal(snap.builder.cpuLimit, 1.5);
  assert.equal(snap.builder.maxParallelism, 1);
  assert.match(snap.builder.fingerprint!, /^[0-9a-f]{16}$/);
});

test("big host snapshot reports caps disabled with null limits", () => {
  const snap = hostResources({
    heapCapMb: 0,
    concurrency: { limit: 2, active: 0, waiting: 0 },
    env: {},
    totalMemBytes: 16 * GB,
    freeMemBytes: 8 * GB,
    cpus: 8,
    load1: 0,
    meminfoText: "",
  });
  assert.equal(snap.swapTotalMb, null);
  assert.equal(snap.builder.capsEnabled, false);
  assert.equal(snap.builder.memoryMb, null);
  assert.equal(snap.builder.fingerprint, null);
});
