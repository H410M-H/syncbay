/**
 * Verification: instance tier table integrity + cap resolution.
 * Pure logic only — no DB, no network. Placeholder specs: see tiers.ts.
 */
import assert from "node:assert";
import { readFileSync } from "node:fs";
import {
  INSTANCE_TIERS,
  INSTANCE_TIER_IDS,
  coerceInstanceType,
  isTierGrandfathered,
  resolveTierCaps,
  tierEnforcementMode,
  tierOptionLabel,
} from "../src/lib/tiers";

// Table integrity: every id present, positive specs, sellable tiers fit the
// current 1 GiB runner, labels carry no fixed prices.
for (const id of INSTANCE_TIER_IDS) {
  const tier = INSTANCE_TIERS[id];
  assert.equal(tier.id, id);
  assert.ok(tier.vcpu > 0 && tier.memoryMb > 0, `${id} specs positive`);
  if (tier.sellable) assert.ok(tier.memoryMb <= 1024, `${id} sellable fits 1 GiB runner`);
  assert.ok(!tierOptionLabel(tier).includes("$"), `${id} label has no fixed price`);
}
assert.equal(INSTANCE_TIERS.lite.memoryMb, 512);
assert.equal(INSTANCE_TIERS["standard-1"].memoryMb, 1024);
assert.equal(INSTANCE_TIERS["standard-2"].sellable, false);
assert.equal(INSTANCE_TIERS["standard-4"].sellable, false);

// Coercion: unknown values fall back to lite.
assert.equal(coerceInstanceType("standard-2"), "standard-2");
assert.equal(coerceInstanceType("huge"), "lite");
assert.equal(coerceInstanceType(undefined), "lite");

// Flag parsing defaults off.
assert.equal(tierEnforcementMode({}), "off");
assert.equal(tierEnforcementMode({ TIER_ENFORCEMENT: "log" }), "log");
assert.equal(tierEnforcementMode({ TIER_ENFORCEMENT: "enforce" }), "enforce");
assert.equal(tierEnforcementMode({ TIER_ENFORCEMENT: "yes" }), "off");

// Grandfathering: no cutoff = everyone grandfathered; cutoff splits by age.
assert.equal(isTierGrandfathered("2026-01-01", {}), true);
assert.equal(isTierGrandfathered("2026-01-01", { TIER_ENFORCEMENT_CUTOFF: "2026-06-01" }), true);
assert.equal(isTierGrandfathered("2026-07-01", { TIER_ENFORCEMENT_CUTOFF: "2026-06-01" }), false);
assert.equal(isTierGrandfathered(null, { TIER_ENFORCEMENT_CUTOFF: "2026-06-01" }), true);

// Caps: off/log/grandfathered keep today's uniform 1g/1.
for (const mode of ["off", "log"] as const) {
  const caps = resolveTierCaps({ instanceType: "lite", mode, grandfathered: false });
  assert.deepEqual([caps.memoryMb, caps.cpus, caps.applied], [1024, 1, false]);
}
const gf = resolveTierCaps({ instanceType: "lite", mode: "enforce", grandfathered: true });
assert.deepEqual([gf.memoryMb, gf.cpus, gf.applied], [1024, 1, false]);

// Enforce applies tier caps, clamped by operator ceiling and host RAM.
const lite = resolveTierCaps({ instanceType: "lite", mode: "enforce", grandfathered: false });
assert.deepEqual([lite.memoryMb, lite.cpus, lite.applied, lite.clamped], [512, 0.25, true, false]);
const clamped = resolveTierCaps({
  instanceType: "standard-4",
  mode: "enforce",
  grandfathered: false,
  envMemoryCeilingMb: 1024,
  envCpuCeiling: 1,
  hostMemoryMb: 1024,
});
assert.deepEqual([clamped.memoryMb, clamped.cpus, clamped.applied, clamped.clamped], [768, 1, true, true]);

// Dispatch payload carries tier fields (source assertion, no DB).
const driver = readFileSync(new URL("../src/lib/orchestrator/runner-driver.ts", import.meta.url), "utf8");
assert.ok(driver.includes("instanceType: params.instanceType"), "webhook payload carries instanceType");
assert.ok(driver.includes("tierEnforcement: params.tierEnforcement"), "payload carries flag");
const engine = readFileSync(new URL("../src/lib/orchestrator/engine.ts", import.meta.url), "utf8");
assert.ok(engine.includes("instanceType: coerceInstanceType(service?.instanceType)"), "engine dispatches tier");

// No hardcoded tier specs outside the tier module (dashboard/docs copy).
for (const rel of [
  "../src/app/dashboard/services/new/page.tsx",
  "../src/app/dashboard/projects/[id]/page.tsx",
]) {
  const src = readFileSync(new URL(rel, import.meta.url), "utf8");
  assert.ok(!/Dedicated-4|256MB|\$7\/mo|\$15\/mo|\$35\/mo/.test(src), `${rel} has no stale tier claims`);
  assert.ok(src.includes("INSTANCE_TIERS"), `${rel} renders tiers from the module`);
}

console.log("verify-tiers: all assertions passed");
