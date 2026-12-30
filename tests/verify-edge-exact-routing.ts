/**
 * Regression: edge DB resolution must be exact-only (no fuzzy cross-tenant
 * routing), and the Prisma client must cap connections per serverless
 * instance. Run: npx tsx tests/verify-edge-exact-routing.ts
 */
import assert from "node:assert";
import { exactHostnameCandidates } from "../src/lib/edge/resolve";
import { withConnectionLimit } from "../src/lib/db";

// Bare platform subdomain -> itself + its exact platform hostname only.
assert.deepEqual(exactHostnameCandidates("web-production"), [
  "web-production",
  "web-production.syncbay.app",
]);
// Full platform hostname stays exact; never widened to a prefix.
assert.deepEqual(exactHostnameCandidates("web-production.syncbay.app"), [
  "web-production.syncbay.app",
]);
// Similarly named tenants produce disjoint candidate sets.
const a = new Set(exactHostnameCandidates("web-production"));
for (const c of exactHostnameCandidates("web-production-2")) {
  assert.ok(!a.has(c), `candidate overlap: ${c}`);
}
assert.deepEqual(exactHostnameCandidates("  Emochipk.Syncbay.App. "), [
  "emochipk.syncbay.app",
]);
assert.deepEqual(exactHostnameCandidates(""), []);

// Connection cap: added when absent, operator value respected.
const capped = new URL(withConnectionLimit("postgresql://u:p@host:5432/db")!);
assert.equal(capped.searchParams.get("connection_limit"), "1");
assert.equal(capped.searchParams.get("pool_timeout"), "20");
const kept = new URL(
  withConnectionLimit("postgresql://u:p@host:5432/db?connection_limit=5")!
);
assert.equal(kept.searchParams.get("connection_limit"), "5");
assert.equal(withConnectionLimit(undefined), undefined);
assert.equal(withConnectionLimit("not a url"), "not a url");

console.log("verify-edge-exact-routing: all assertions passed");
