/**
 * Verification: staff-triggered redeploy of a customer's service.
 * Pure: permission matrix + source needles. The owner paths
 * (deployment.trigger/redeploy) require workspace membership, so staff
 * need their own audited action to retry a tester after a platform fix.
 */
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { can, gateFor } from "../src/lib/admin/permissions";

for (const role of ["SUPER_ADMIN", "ADMIN", "SUPPORT"] as const) {
  assert.ok(can(role, "service.redeploy"), `${role} can service.redeploy`);
  assert.strictEqual(gateFor(role, "service.redeploy"), "reason", `${role} redeploy needs a reason`);
}
for (const role of ["MODERATOR", "BILLING", "VIEWER"] as const) {
  assert.ok(!can(role, "service.redeploy"), `${role} cannot service.redeploy`);
}

const router = readFileSync("src/server/routers/admin.ts", "utf8");
for (const needle of [
  'staffProcedure("service.redeploy")',
  "redeployService",
  "redeployFromDeployment",
  "assertServiceMayRun",
  "requireRunnerReady()",
  '"service.redeploy"',
  // Rebuild by default: a fast redeploy reuses the pre-fix image.
  "const rebuild = input.rebuild ?? true;",
]) {
  assert.ok(router.includes(needle), `admin router contains ${needle}`);
}

const ui = readFileSync("src/app/admin/workspaces/[id]/page.tsx", "utf8");
for (const needle of ["service.redeploy", "redeployService", "Redeploy"]) {
  assert.ok(ui.includes(needle), `admin workspace UI contains ${needle}`);
}

console.log("verify-staff-redeploy: ok");
