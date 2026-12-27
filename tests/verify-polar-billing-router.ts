/** Pure/static Polar billing-router regressions: no DB, network, or charges. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { STAFF_UNLIMITED_PLAN } from "../src/lib/billing/plan-limits";

// Staff-owned default is unlimited, with no -1 sentinels.
assert.equal(STAFF_UNLIMITED_PLAN.maxServices, null);
assert.equal(STAFF_UNLIMITED_PLAN.maxMembers, null);
assert.equal(STAFF_UNLIMITED_PLAN.customDomains, true);

const router = readFileSync("src/server/routers/billing.ts", "utf8");
for (const needle of [
  "createPlanCheckout",
  "createCustomerPortalSession",
  "resumeSubscription",
  "external_customer_id: input.workspaceId",
  "customer_ip_address: clientIp(ctx.headers)",
  "syncbay_org_id: input.workspaceId",
  "plan_key: input.plan",
  "billing_interval: input.interval",
  "customerSessions.create",
  "customer_portal_url",
  "subscriptions.update(ws.polarSubscriptionId",
  "cancel_at_period_end: cancelAtPeriodEnd",
  "portalAvailable",
  "already has a Polar subscription",
]) {
  assert.ok(router.includes(needle), `billing router missing ${needle}`);
}
// Plan checkout must not sell through Stripe or leak product IDs to clients.
assert.ok(!router.includes("createSubscriptionCheckout"), "Stripe checkout procedure still present");
assert.ok(!/stripe/i.test(router.replace(/legacy Stripe id columns|Stripe code has been removed/g, "")), "Stripe code still present in billing router");
assert.ok(!router.includes("POLAR_PRODUCT_ID"), "env product IDs leaked into router");

const limits = readFileSync("src/lib/billing/plan-limits.ts", "utf8");
for (const needle of ["isStaffOwnedWorkspace", "SUPER_ADMIN", "ADMIN", "revokedAt", 'role: "OWNER"']) {
  assert.ok(limits.includes(needle), `plan-limits missing ${needle}`);
}
console.log("Polar billing router regressions passed (checkout/portal/cancel, staff unlimited, Stripe removed).");
