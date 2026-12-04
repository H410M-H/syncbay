/** Pure configuration regression: no DB, network, or payment provider calls. */
import assert from "node:assert/strict";
import { CREDIT_PACK_LIST, getPolarProductIdForPack, getPublicCreditPacks } from "../src/lib/billing/polar-products";

const keys = ["POLAR_ACCESS_TOKEN", "POLAR_WEBHOOK_SECRET", ...CREDIT_PACK_LIST.map(p => p.envVar)];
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
  console.log("Polar config regressions passed (missing, partial, ready, whitespace, public fields).");
} finally {
  keys.forEach((key, i) => {
    if (saved[i] === undefined) delete process.env[key];
    else process.env[key] = saved[i];
  });
}
