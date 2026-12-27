/** Pure configuration regression: no DB, network, or payment provider calls. */
import assert from "node:assert/strict";
import { CREDIT_PACK_LIST, getPolarProductIdForPack, getPublicCreditPacks } from "../src/lib/billing/polar-products";
import {
  POLAR_PLAN_PRODUCTS,
  getPolarProductIdForPlan,
  getPublicPolarPlanProducts,
  missingPolarPlanProducts,
  polarPlanProductEnvVar,
  resolvePolarPlanProduct,
} from "../src/lib/billing/polar-plan-products";
import { parsePolarEnvironment } from "../src/lib/billing/polar-env";

const keys = ["POLAR_ACCESS_TOKEN", "POLAR_WEBHOOK_SECRET", "POLAR_ENV", ...CREDIT_PACK_LIST.map(p => p.envVar), ...POLAR_PLAN_PRODUCTS.map(p => p.envVar)];
const saved = keys.map(key => process.env[key]);
try {
  for (const key of keys) delete process.env[key];
  assert.ok(getPublicCreditPacks().every(pack => !pack.available));
  assert.throws(() => getPolarProductIdForPack("starter_10"), /temporarily unavailable/);
  process.env.POLAR_ACCESS_TOKEN = "test-only-token";
  process.env.POLAR_PRODUCT_ID_CREDITS_10 = " test-product-10 ";
  // Never take money when paid-order webhook verification cannot run.
  assert.ok(getPublicCreditPacks().every(pack => !pack.available));
  assert.throws(() => getPolarProductIdForPack("starter_10"), /temporarily unavailable/);
  process.env.POLAR_WEBHOOK_SECRET = "test-only-secret";
  // POLAR_ENV unset fails closed even with token+secret+product.
  assert.ok(getPublicCreditPacks().every(pack => !pack.available));
  process.env.POLAR_ENV = "Production";
  assert.ok(getPublicCreditPacks().every(pack => !pack.available), "POLAR_ENV is exact/case-sensitive");
  process.env.POLAR_ENV = "sandbox";
  assert.deepEqual(getPublicCreditPacks().map(pack => pack.available), [true, false, false]);
  assert.equal(getPolarProductIdForPack("starter_10"), "test-product-10");
  assert.throws(() => getPolarProductIdForPack("builder_25"), /temporarily unavailable/);
  for (const pack of CREDIT_PACK_LIST) process.env[pack.envVar] = `test-product-${pack.key}`;
  assert.ok(getPublicCreditPacks().every(pack => pack.available));
  process.env.POLAR_ACCESS_TOKEN = "   ";
  assert.ok(getPublicCreditPacks().every(pack => !pack.available));
  assert.throws(() => getPolarProductIdForPack("starter_10"), error =>
    error instanceof Error && !/POLAR_|test-only/.test(error.message));
  // Public catalog exposes readiness, never product IDs, env keys, tokens or secrets.
  const publicJson = JSON.stringify(getPublicCreditPacks());
  assert.doesNotMatch(publicJson, /test-product|test-only|POLAR_|envVar/);
  assert.deepEqual(getPublicCreditPacks().map(pack => pack.totalCredits), [1000, 2750, 12000]);
  // --- plan products: 8 priced products, annual = 10x monthly, credits = price ---
  assert.equal(POLAR_PLAN_PRODUCTS.length, 8);
  assert.equal(polarPlanProductEnvVar("pro", "annual"), "POLAR_PRODUCT_ID_PLAN_PRO_ANNUAL");
  for (const product of POLAR_PLAN_PRODUCTS) {
    assert.equal(product.includedCreditsCents, product.priceCents);
    assert.equal(product.recurringInterval, product.interval === "annual" ? "year" : "month");
  }
  const priceOf = (plan: string, interval: string) =>
    POLAR_PLAN_PRODUCTS.find(p => p.planKey === plan && p.interval === interval)!.priceCents;
  assert.deepEqual(
    ["hobby", "pro", "max", "team"].map(plan => [priceOf(plan, "monthly"), priceOf(plan, "annual")]),
    [[500, 5000], [1500, 15000], [5000, 50000], [10000, 100000]]
  );
  assert.equal(missingPolarPlanProducts().length, 8);
  assert.ok(getPublicPolarPlanProducts().every(p => !p.available));
  assert.throws(() => getPolarProductIdForPlan("pro", "monthly"), /temporarily unavailable/);
  for (const product of POLAR_PLAN_PRODUCTS) process.env[product.envVar] = `plan-product-${product.planKey}-${product.interval}`;
  process.env.POLAR_ACCESS_TOKEN = "test-only-token";
  process.env.POLAR_WEBHOOK_SECRET = "test-only-secret";
  assert.equal(missingPolarPlanProducts().length, 0);
  assert.ok(getPublicPolarPlanProducts().every(p => p.available));
  assert.equal(getPolarProductIdForPlan("team", "annual"), "plan-product-team-annual");
  // Exact-ID resolution only; unknown/ambiguous IDs resolve to null.
  assert.equal(resolvePolarPlanProduct("plan-product-max-monthly")?.planKey, "max");
  assert.equal(resolvePolarPlanProduct("plan-product-max"), null);
  assert.equal(resolvePolarPlanProduct(null), null);
  process.env.POLAR_PRODUCT_ID_PLAN_HOBBY_MONTHLY = "plan-product-max-monthly";
  assert.equal(resolvePolarPlanProduct("plan-product-max-monthly"), null, "duplicate ID config is ambiguous");
  const publicPlanJson = JSON.stringify(getPublicPolarPlanProducts());
  assert.doesNotMatch(publicPlanJson, /plan-product|POLAR_|envVar/);
  // Env parsing is exact.
  assert.equal(parsePolarEnvironment("sandbox"), "sandbox");
  assert.equal(parsePolarEnvironment("production"), "production");
  assert.equal(parsePolarEnvironment(" sandbox"), null);
  assert.equal(parsePolarEnvironment(undefined), null);
  console.log("Polar config regressions passed (packs, plan products, exact env, public fields).");
} finally {
  keys.forEach((key, i) => {
    if (saved[i] === undefined) delete process.env[key];
    else process.env[key] = saved[i];
  });
}
