/**
 * Verification: daily past-due dunning + legacy usage-billing adjustment
 * flag (PR6). Fake DB/deps: no Postgres, email, Polar or Stripe calls.
 * Also asserts Stripe code is gone from the billing router/invoicing.
 */
import assert from "node:assert";
import { readFileSync, existsSync } from "node:fs";
import { runPastDueDunning } from "../src/lib/billing/dunning";
import { legacyUsageAdjustmentEnabled } from "../src/lib/billing/invoicing";

function fakeDb(workspaces: any[]) {
  const updates: Array<{ id: string; data: any }> = [];
  const audits: any[] = [];
  return {
    updates,
    audits,
    workspace: {
      findMany: async () => workspaces,
      update: async ({ where, data }: any) => {
        updates.push({ id: where.id, data });
        const ws = workspaces.find((w) => w.id === where.id);
        if (ws) Object.assign(ws, data);
        return ws;
      },
    },
    workspaceMember: { findMany: async () => [] },
    auditLogEntry: { create: async ({ data }: any) => { audits.push(data); return data; } },
  };
}

const members = [{ user: { email: "owner@example.com" } }, { user: { email: "admin@example.com" } }];

async function main() {
  const now = new Date("2026-12-05T09:00:00Z");

  // In grace: pause + notify once per day.
  {
    const ws: any = {
      id: "ws1", slug: "acme", name: "Acme", subscriptionPlanKey: "pro", subscriptionStatus: "past_due",
      subscriptionInterval: "annual", manualPlanKey: null, manualPlanExpiresAt: null,
      pastDueSince: new Date("2026-12-01T00:00:00Z"), graceEndsAt: new Date("2026-12-11T00:00:00Z"),
      pastDueLastNotifiedAt: null, members,
    };
    const db = fakeDb([ws]);
    const emails: any[] = [];
    let paused = 0;
    const deps = {
      db, now,
      pauseServices: async () => { paused += 1; return { stopped: ["svc1"], failed: [] }; },
      sendEmail: async (p: any) => { emails.push(p); },
    };
    const run = await runPastDueDunning(deps);
    assert.strictEqual(run.notified, 1);
    assert.strictEqual(run.downgraded, 0);
    assert.strictEqual(paused, 1, "services paused during grace");
    assert.strictEqual(emails.length, 1);
    assert.deepStrictEqual(emails[0].to, ["owner@example.com", "admin@example.com"]);
    assert.match(emails[0].description, /Manage billing \(Polar\)/);
    assert.match(emails[0].description, /2026-12-11/);
    assert.strictEqual(emails[0].amount, "$150.00", "annual Pro price");
    assert.ok(db.updates.some((u) => u.data.pastDueLastNotifiedAt), "daily marker set");
    // Second run same day: no second email.
    const run2 = await runPastDueDunning(deps);
    assert.strictEqual(run2.outcomes[0].action, "already_notified_today");
    assert.strictEqual(emails.length, 1, "notify at most once per UTC day");
    // Next day: notify again.
    const run3 = await runPastDueDunning({ ...deps, now: new Date("2026-12-06T09:00:00Z") });
    assert.strictEqual(run3.notified, 1);
    assert.strictEqual(emails.length, 2, "daily notification during grace");
  }

  // After grace: downgrade to Free, final notice, services stay paused.
  {
    const ws: any = {
      id: "ws2", slug: "late", name: "Late", subscriptionPlanKey: "team", subscriptionStatus: "past_due",
      subscriptionInterval: "monthly", manualPlanKey: null, manualPlanExpiresAt: null,
      pastDueSince: new Date("2026-11-20T00:00:00Z"), graceEndsAt: new Date("2026-11-30T00:00:00Z"),
      pastDueLastNotifiedAt: new Date("2026-11-29T00:00:00Z"), members,
    };
    const db = fakeDb([ws]);
    const emails: any[] = [];
    const run = await runPastDueDunning({
      db, now,
      pauseServices: async () => ({ stopped: ["a", "b"], failed: [] }),
      sendEmail: async (p: any) => { emails.push(p); },
    });
    assert.strictEqual(run.downgraded, 1);
    assert.strictEqual(ws.subscriptionPlanKey, "free");
    assert.strictEqual(ws.subscriptionStatus, "canceled");
    assert.strictEqual(ws.graceEndsAt, null);
    assert.match(emails[0].description, /downgraded to Free/);
    assert.ok(db.audits.some((a) => a.action === "billing.past_due_downgraded"));
  }

  // Manual plan: skipped entirely (no pause, no email).
  {
    const ws: any = {
      id: "ws3", slug: "comp", name: "Comp", subscriptionPlanKey: "pro", subscriptionStatus: "past_due",
      subscriptionInterval: "monthly", manualPlanKey: "enterprise", manualPlanExpiresAt: null,
      pastDueSince: new Date("2026-12-01T00:00:00Z"), graceEndsAt: new Date("2026-12-11T00:00:00Z"),
      pastDueLastNotifiedAt: null, members,
    };
    const db = fakeDb([ws]);
    let touched = 0;
    const run = await runPastDueDunning({
      db, now,
      pauseServices: async () => { touched += 1; return { stopped: [], failed: [] }; },
      sendEmail: async () => { touched += 1; },
    });
    assert.strictEqual(run.outcomes[0].action, "skipped_manual_plan");
    assert.strictEqual(touched, 0);
  }

  // Legacy usage-billing adjustment flag: off by default, option/env opt-in.
  delete process.env.USAGE_BILLING_LEGACY_ADJUSTMENT;
  assert.strictEqual(legacyUsageAdjustmentEnabled(), false);
  assert.strictEqual(legacyUsageAdjustmentEnabled({ legacyAdjustment: true }), true);
  process.env.USAGE_BILLING_LEGACY_ADJUSTMENT = "1";
  assert.strictEqual(legacyUsageAdjustmentEnabled(), true);
  assert.strictEqual(legacyUsageAdjustmentEnabled({ legacyAdjustment: false }), false, "explicit option wins over env");
  delete process.env.USAGE_BILLING_LEGACY_ADJUSTMENT;

  // Stripe removal: no Stripe procedures/imports left in router or invoicing.
  const router = readFileSync("src/server/routers/billing.ts", "utf8");
  assert.ok(!/stripe/i.test(router.replace(/legacy Stripe id columns|Stripe code has been removed/g, "")), "billing router has no Stripe code");
  for (const gone of ["createSetupIntent", "listPaymentMethods", "createSubscriptionCheckout", "payInvoice"]) {
    assert.ok(!router.includes(gone), `${gone} removed`);
  }
  const invoicing = readFileSync("src/lib/billing/invoicing.ts", "utf8");
  assert.ok(!invoicing.includes("issueStripeInvoice") && !invoicing.includes("getStripe"), "invoicing has no Stripe issuance");
  assert.ok(invoicing.includes("USAGE_BILLING_LEGACY_ADJUSTMENT"), "legacy adjustment flag wired");
  for (const f of [
    "src/lib/billing/payment-engine.ts",
    "src/lib/billing/stripe-client.ts",
    "src/lib/billing/stripe-webhooks.ts",
    "src/lib/billing/subscription-engine.ts",
    "src/lib/billing/card-display.ts",
    "src/app/api/webhooks/stripe/route.ts",
  ]) {
    assert.ok(!existsSync(f), `${f} deleted`);
  }
  const cron = readFileSync("src/app/api/cron/dunning/route.ts", "utf8");
  assert.ok(cron.includes("isAuthorizedCronRequest") && cron.includes("runPastDueDunning"), "daily dunning cron route wired + authorized");
  const sweep = readFileSync("src/app/api/cron/sweep/route.ts", "utf8");
  assert.ok(sweep.includes("runPastDueDunning"), "sweep also runs dunning");

  console.log("verify-polar-dunning: all checks passed");
}

main().then(
  () => process.exit(0),
  (err) => { console.error("verify-polar-dunning FAILED:", err); process.exit(1); }
);
