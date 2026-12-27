/**
 * Verification: Polar staff billing permissions and procedure wiring (PR5).
 * Pure: permission matrix + source needles. The DB-backed behaviour
 * (credit adjust / plan assign+revoke / spend cap / refund guards / audit)
 * is covered in tests/verify-admin.ts section 9.
 */
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { PERMISSIONS, can, gateFor, permissionsOf } from "../src/lib/admin/permissions";

// SUPER_ADMIN holds every permission, including the new billing ones, and
// (per the admin router) may grant/revoke any staff role.
assert.deepStrictEqual(permissionsOf("SUPER_ADMIN"), PERMISSIONS);
for (const p of ["billing.credit.adjust", "billing.plan.assign", "billing.refund", "workspace.spend_cap.set"] as const) {
  assert.ok(can("SUPER_ADMIN", p), `SUPER_ADMIN can ${p}`);
  assert.ok(can("ADMIN", p), `ADMIN can ${p}`);
  assert.ok(can("BILLING", p), `BILLING can ${p}`);
  for (const role of ["SUPPORT", "MODERATOR", "VIEWER"] as const) {
    assert.ok(!can(role, p), `${role} cannot ${p}`);
  }
}
// Money-moving gates: reason for adjust/assign/spend-cap, typed confirm for refund.
assert.strictEqual(gateFor("BILLING", "billing.credit.adjust"), "reason");
assert.strictEqual(gateFor("BILLING", "billing.plan.assign"), "reason");
assert.strictEqual(gateFor("BILLING", "workspace.spend_cap.set"), "reason");
assert.strictEqual(gateFor("BILLING", "billing.refund"), "confirm");
assert.strictEqual(gateFor("SUPER_ADMIN", "billing.refund"), "confirm");

const router = readFileSync("src/server/routers/admin.ts", "utf8");
for (const needle of [
  'staffProcedure("billing.credit.adjust")',
  'staffProcedure("billing.plan.assign")',
  'staffProcedure("billing.refund")',
  'staffProcedure("workspace.spend_cap.set")',
  "getPolarClient().refunds.create",
  "order_id: txn.polarOrderId",
  "STAFF_ADJUSTMENT",
  "manualPlanKey: input.planKey",
  "polarCustomerId",
  "polarSubscriptionId",
  "creditTransactions",
  // Revenue includes Polar rows, refunds negative.
  'kind: { in: ["TOPUP", "PLAN_INCLUDED", "REFUND"] }',
  // Audit actions for every staff billing mutation.
  '"billing.credit.adjust"',
  '"billing.plan.assign"',
  '"billing.plan.revoke"',
  '"billing.refund"',
  '"workspace.spend_cap.set"',
]) {
  assert.ok(router.includes(needle), `admin router contains ${needle}`);
}
// Refund must not double-reverse credits locally; the webhook owns reversal.
assert.ok(router.includes("order.refunded webhook"), "refund defers credit reversal to webhook");

const ui = readFileSync("src/app/admin/workspaces/[id]/page.tsx", "utf8");
for (const needle of [
  "billing.credit.adjust",
  "billing.plan.assign",
  "billing.refund",
  "workspace.spend_cap.set",
  "polarCustomerId",
  "polarSubscriptionId",
  "creditTransactions",
  "effectivePlanKey",
]) {
  assert.ok(ui.includes(needle), `admin workspace UI contains ${needle}`);
}

console.log("verify-polar-staff-billing: all checks passed");
