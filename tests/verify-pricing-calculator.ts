/**
 * Verification: pricing-page calculator vs the usage rate card (pure functions only).
 *
 * The calculator on /pricing must never drift from src/lib/billing/pricing.ts:
 * quantities are one always-on service over a 730-hour month, each line is
 * Math.round(quantity * rateCents) from USAGE_RATE_CARD, and the total is the
 * sum of the rounded lines — exactly what priceUsage/estimateCostCents bill.
 * Expected cents below are pinned, so an accidental rate or formula change
 * fails here instead of silently changing the public estimate.
 *
 * Usage: npm run test:pricing-calculator
 */

import assert from "node:assert";
import {
  PRICING_HOURS_PER_MONTH,
  USAGE_RATE_CARD,
  estimateCostCents,
  estimateMonthlyServiceCost,
  formatRateDollars,
  type CalculatorResourceType,
} from "../src/lib/billing/pricing";

let passed = 0;
const ok = (msg: string) => {
  passed += 1;
  console.log(`  ✔ ${msg}`);
};

console.log("\n[1] Rate card the calculator prices from (pinned)");
assert.strictEqual(PRICING_HOURS_PER_MONTH, 730);
assert.deepStrictEqual(
  Object.fromEntries(Object.entries(USAGE_RATE_CARD).map(([type, rate]) => [type, rate.cents])),
  {
    CPU_ACTIVE_SECONDS: 0.002,
    MEMORY_GIB_HOURS: 0.5,
    DISK_GB_HOURS: 0.01,
    EGRESS_GB: 9,
    DB_STORAGE_GB: 2,
    BUCKET_STORAGE_GB: 1.5,
  }
);
assert.strictEqual(formatRateDollars("CPU_ACTIVE_SECONDS"), "$0.00002");
assert.strictEqual(formatRateDollars("MEMORY_GIB_HOURS"), "$0.005");
assert.strictEqual(formatRateDollars("EGRESS_GB"), "$0.09");
ok("730-hour month; rate-card cents and display rates unchanged");

interface Case {
  label: string;
  vcpu: number;
  memoryGib: number;
  egressGb: number;
  cpuSeconds: number;
  memoryGibHours: number;
  lineCents: Record<CalculatorResourceType, number>;
  totalCents: number;
}

const CASES: Case[] = [
  {
    // The page defaults.
    label: "page defaults (0.25 vCPU, 0.5 GiB, 20 GB)",
    vcpu: 0.25,
    memoryGib: 0.5,
    egressGb: 20,
    cpuSeconds: 657_000,
    memoryGibHours: 365,
    // 657000*0.002=1314; 365*0.5=182.5 -> 183 (per-line rounding); 20*9=180.
    lineCents: { CPU_ACTIVE_SECONDS: 1314, MEMORY_GIB_HOURS: 183, EGRESS_GB: 180 },
    totalCents: 1677,
  },
  {
    // Slider minimums.
    label: "slider minimums (0.05 vCPU, 0.125 GiB, 0 GB)",
    vcpu: 0.05,
    memoryGib: 0.125,
    egressGb: 0,
    cpuSeconds: 131_400,
    memoryGibHours: 91.25,
    // 131400*0.002=262.8 -> 263; 91.25*0.5=45.625 -> 46; no egress.
    lineCents: { CPU_ACTIVE_SECONDS: 263, MEMORY_GIB_HOURS: 46, EGRESS_GB: 0 },
    totalCents: 309,
  },
  {
    // Slider maximums.
    label: "slider maximums (2 vCPU, 4 GiB, 500 GB)",
    vcpu: 2,
    memoryGib: 4,
    egressGb: 500,
    cpuSeconds: 5_256_000,
    memoryGibHours: 2920,
    lineCents: { CPU_ACTIVE_SECONDS: 10_512, MEMORY_GIB_HOURS: 1460, EGRESS_GB: 4500 },
    totalCents: 16_472,
  },
  {
    label: "round service (1 vCPU, 1 GiB, 100 GB)",
    vcpu: 1,
    memoryGib: 1,
    egressGb: 100,
    cpuSeconds: 2_628_000,
    memoryGibHours: 730,
    lineCents: { CPU_ACTIVE_SECONDS: 5256, MEMORY_GIB_HOURS: 365, EGRESS_GB: 900 },
    totalCents: 6521,
  },
  {
    label: "all zero",
    vcpu: 0,
    memoryGib: 0,
    egressGb: 0,
    cpuSeconds: 0,
    memoryGibHours: 0,
    lineCents: { CPU_ACTIVE_SECONDS: 0, MEMORY_GIB_HOURS: 0, EGRESS_GB: 0 },
    totalCents: 0,
  },
];

console.log("\n[2] Calculator outputs for representative inputs");
for (const c of CASES) {
  const estimate = estimateMonthlyServiceCost({ vcpu: c.vcpu, memoryGib: c.memoryGib, egressGb: c.egressGb });
  assert.strictEqual(estimate.hoursPerMonth, 730, c.label);
  assert.strictEqual(estimate.cpuSeconds, c.cpuSeconds, c.label);
  assert.strictEqual(estimate.memoryGibHours, c.memoryGibHours, c.label);
  assert.strictEqual(estimate.egressGb, c.egressGb, c.label);
  assert.deepStrictEqual(estimate.lineCents, c.lineCents, c.label);
  assert.strictEqual(estimate.totalCents, c.totalCents, c.label);

  // Drift guard: recompute from the rate-card constants, independent of the helper.
  const quantities: Record<CalculatorResourceType, number> = {
    CPU_ACTIVE_SECONDS: c.vcpu * PRICING_HOURS_PER_MONTH * 3600,
    MEMORY_GIB_HOURS: c.memoryGib * PRICING_HOURS_PER_MONTH,
    EGRESS_GB: c.egressGb,
  };
  for (const type of Object.keys(quantities) as CalculatorResourceType[]) {
    assert.strictEqual(
      estimate.lineCents[type],
      Math.round(quantities[type] * USAGE_RATE_CARD[type].cents),
      `${c.label}: ${type} line must equal quantity x rate card`
    );
  }
  // Total = sum of rounded lines = what an invoice would charge for the same usage.
  assert.strictEqual(
    estimate.totalCents,
    estimate.lineCents.CPU_ACTIVE_SECONDS + estimate.lineCents.MEMORY_GIB_HOURS + estimate.lineCents.EGRESS_GB,
    c.label
  );
  assert.strictEqual(estimate.totalCents, estimateCostCents(quantities), c.label);
  ok(`${c.label} -> ${c.totalCents} cents ($${(c.totalCents / 100).toFixed(2)}/mo)`);
}

console.log("\n[3] Invalid inputs cannot produce a negative or NaN estimate");
for (const input of [
  { vcpu: -1, memoryGib: -0.5, egressGb: -20 },
  { vcpu: Number.NaN, memoryGib: Number.POSITIVE_INFINITY, egressGb: Number.NaN },
]) {
  const estimate = estimateMonthlyServiceCost(input);
  assert.deepStrictEqual(estimate.lineCents, { CPU_ACTIVE_SECONDS: 0, MEMORY_GIB_HOURS: 0, EGRESS_GB: 0 });
  assert.strictEqual(estimate.totalCents, 0);
}
ok("negative / NaN / infinite inputs are treated as zero usage");


console.log("\n[4] Worked bill examples on /pricing (28 Dec 2026) recomputed from invoice math");
// Examples, not quotes. 730h month, average active CPU, taxes excluded,
// DB/object storage not metered yet ($0). Cron calls are not separately
// metered; the service usage they cause is. Each service is priced with
// estimateMonthlyServiceCost (the invoice path); egress is priced once per
// workspace example. Totals must match the pricing page exactly.
const WORKED_BILLS = [
  {
    label: "A Hobby small production app + DB + daily cron",
    services: [{ vcpu: 0.05, memoryGib: 0.5 }],
    egressGb: 20,
    planCents: 500,
    usageCents: 626,
    totalDueCents: 626,
  },
  {
    label: "B Pro API + worker + cron",
    services: [
      { vcpu: 0.1, memoryGib: 0.5 },
      { vcpu: 0.05, memoryGib: 0.5 },
    ],
    egressGb: 50,
    planCents: 1500,
    usageCents: 1605,
    totalDueCents: 1605,
  },
  {
    label: "C Max growing app + worker + DB + storage",
    services: [
      { vcpu: 0.25, memoryGib: 1 },
      { vcpu: 0.1, memoryGib: 0.5 },
    ],
    egressGb: 200,
    planCents: 5000,
    usageCents: 4188,
    totalDueCents: 5000,
  },
];
for (const bill of WORKED_BILLS) {
  const serviceCents = bill.services.reduce(
    (sum, svc) =>
      sum + estimateMonthlyServiceCost({ vcpu: svc.vcpu, memoryGib: svc.memoryGib, egressGb: 0 }).totalCents,
    0
  );
  const egressCents = Math.round(bill.egressGb * USAGE_RATE_CARD.EGRESS_GB.cents);
  const usageCents = serviceCents + egressCents;
  assert.strictEqual(usageCents, bill.usageCents, `${bill.label}: usage`);
  // Credits equal the plan price; total due is the greater of plan and usage.
  assert.strictEqual(Math.max(bill.planCents, usageCents), bill.totalDueCents, `${bill.label}: total due`);
  ok(`${bill.label} -> usage ${usageCents} cents, total due ${bill.totalDueCents} cents`);
}

console.log(`\n${passed} checks passed`);
