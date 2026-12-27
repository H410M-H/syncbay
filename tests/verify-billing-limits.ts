/** Pure billing-limit regressions: no DB, network, or payment provider calls. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { effectivePlan, getSubscriptionPlan, limitReached, isBillingInterval, isPaidPlanKey, planIncludedCreditsCents, planPriceCents, subscriptionAccess } from "../src/lib/billing/pricing";
import { withCheckoutSessionId } from "../src/lib/billing/subscription-engine";

// Default / unknown plan is Free, never Hobby.
assert.equal(getSubscriptionPlan(null).key, "free");
assert.equal(getSubscriptionPlan(undefined).key, "free");
assert.equal(getSubscriptionPlan("nope").key, "free");
assert.equal(effectivePlan(null, null).key, "free");
// Paid limits only while subscription is usable.
assert.equal(effectivePlan("pro", "active").maxServices, 20);
assert.equal(effectivePlan("pro", "trialing").customDomains, true);
// past_due: services stop immediately, paid limits gone, plan retained 10 days.
assert.equal(effectivePlan("pro", "past_due").key, "free");
assert.equal(effectivePlan("pro", "canceled").key, "free");
assert.equal(effectivePlan("pro", null).key, "free");
assert.equal(effectivePlan("free", null).maxServices, 1);
// Limit math, unlimited = null.
assert.equal(limitReached(1, 1), true);
assert.equal(limitReached(5, 4), false);
assert.equal(limitReached(null, 10000), false);
// Annual = 10x monthly, credits = price, Enterprise is custom (null, no -1).
for (const key of ["hobby", "pro", "max", "team"] as const) {
  const plan = getSubscriptionPlan(key);
  assert.equal(plan.annualPriceCents, (plan.monthlyPriceCents ?? 0) * 10);
  assert.equal(planPriceCents(plan, "annual"), plan.annualPriceCents);
  assert.equal(planIncludedCreditsCents(plan, "monthly"), plan.monthlyPriceCents);
  assert.equal(planIncludedCreditsCents(plan, "annual"), plan.annualPriceCents);
}
const enterprise = getSubscriptionPlan("enterprise");
assert.equal(enterprise.monthlyPriceCents, null);
assert.equal(enterprise.annualPriceCents, null);
assert.equal(enterprise.includedCreditsCents, null);
assert.equal(enterprise.maxServices, null);
assert.equal(effectivePlan("enterprise", null).key, "enterprise");
assert.ok(isPaidPlanKey("pro") && !isPaidPlanKey("enterprise") && !isPaidPlanKey("free"));
assert.ok(isBillingInterval("annual") && isBillingInterval("monthly") && !isBillingInterval("yearly"));
// past_due grace: retained plan, stopped services, downgrade due after 10 days.
const pastDueSince = new Date("2026-12-01T00:00:00Z");
const inGrace = subscriptionAccess(
  { subscriptionPlanKey: "pro", subscriptionStatus: "past_due", pastDueSince },
  new Date("2026-12-05T00:00:00Z")
);
assert.equal(inGrace.effectivePlan.key, "free");
assert.equal(inGrace.retainedPlanKey, "pro");
assert.equal(inGrace.servicesStopped, true);
assert.equal(inGrace.graceEndsAt?.toISOString(), "2026-12-11T00:00:00.000Z");
assert.equal(inGrace.downgradeDue, false);
assert.equal(
  subscriptionAccess(
    { subscriptionPlanKey: "pro", subscriptionStatus: "past_due", pastDueSince },
    new Date("2026-12-12T00:00:00Z")
  ).downgradeDue,
  true
);
// Manual (staff) plan wins while unexpired, lapses after expiry.
assert.equal(
  subscriptionAccess({ manualPlanKey: "team", manualPlanExpiresAt: new Date("2027-01-01T00:00:00Z") }, new Date("2026-12-05T00:00:00Z")).effectivePlan.key,
  "team"
);
assert.equal(
  subscriptionAccess({ manualPlanKey: "team", manualPlanExpiresAt: new Date("2026-12-01T00:00:00Z") }, new Date("2026-12-05T00:00:00Z")).effectivePlan.key,
  "free"
);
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
