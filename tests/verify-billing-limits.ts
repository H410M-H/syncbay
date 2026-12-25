/** Pure billing-limit regressions: no DB, network, or payment provider calls. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { effectivePlan, getSubscriptionPlan, limitReached } from "../src/lib/billing/pricing";
import { withCheckoutSessionId } from "../src/lib/billing/subscription-engine";

// Default / unknown plan is Free, never Hobby.
assert.equal(getSubscriptionPlan(null).key, "free");
assert.equal(getSubscriptionPlan(undefined).key, "free");
assert.equal(getSubscriptionPlan("nope").key, "free");
assert.equal(effectivePlan(null, null).key, "free");
// Paid limits only while subscription is usable.
assert.equal(effectivePlan("pro", "active").maxServices, 20);
assert.equal(effectivePlan("pro", "trialing").customDomains, true);
assert.equal(effectivePlan("pro", "past_due").maxMembers, 5);
assert.equal(effectivePlan("pro", "canceled").key, "free");
assert.equal(effectivePlan("pro", null).key, "free");
assert.equal(effectivePlan("free", null).maxServices, 1);
// Limit math, unlimited = -1.
assert.equal(limitReached(1, 1), true);
assert.equal(limitReached(5, 4), false);
assert.equal(limitReached(-1, 10000), false);
// Stripe success URL query joining (no second "?").
assert.equal(
  withCheckoutSessionId("https://www.syncbay.app/dashboard/billing?subscription=success"),
  "https://www.syncbay.app/dashboard/billing?subscription=success&session_id={CHECKOUT_SESSION_ID}"
);
assert.equal(
  withCheckoutSessionId("https://www.syncbay.app/dashboard/billing"),
  "https://www.syncbay.app/dashboard/billing?session_id={CHECKOUT_SESSION_ID}"
);
// Polar webhook fails closed with 503 when unconfigured (like Stripe).
const polarRoute = readFileSync("src/app/api/webhooks/polar/route.ts", "utf8");
assert.match(polarRoute, /Polar webhooks are not configured[\s\S]*?status: 503/);
// Enforcement is wired into creation paths.
for (const [file, needle] of [
  ["src/server/routers/service.ts", "assertServiceLimit"],
  ["src/app/api/v1/services/route.ts", "assertServiceLimit"],
  ["src/server/routers/workspace.ts", "assertMemberLimit"],
  ["src/server/routers/domain.ts", "assertCustomDomainsAllowed"],
  ["src/app/dashboard/usage/page.tsx", "createSubscriptionCheckout"],
  ["src/lib/billing/stripe-webhooks.ts", "grantIncludedCredits"],
] as const) {
  assert.ok(readFileSync(file, "utf8").includes(needle), `${file} missing ${needle}`);
}
console.log("Billing limit regressions passed (free default, effective plan, URL join, Polar 503, enforcement wiring).");
