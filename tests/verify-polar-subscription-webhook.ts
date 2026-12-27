/**
 * Polar subscription webhook proof: plan order grants (monthly + annual in
 * full), exact product-ID resolution (metadata spoofing ignored), unknown
 * plan product throws, lifecycle (cancel-at-period-end / uncanceled /
 * revoked -> Free), past_due grace + recovery, stale subscription guard,
 * partial refunds floored at zero with audit rows, ledger dedupe and
 * claim release on failure. No network/DB/payment — in-memory Prisma fake.
 */
import assert from "node:assert/strict";
import {
  processPolarOrderPaid,
  processPolarOrderRefunded,
  processPolarSubscriptionEvent,
  processPolarWebhookEvent,
  UnknownPolarPlanProductError,
  type PolarWebhookDb,
} from "../src/lib/billing/polar-webhook";

process.env.POLAR_PRODUCT_ID_CREDITS_10 = "prod-pack-10";
process.env.POLAR_PRODUCT_ID_PLAN_HOBBY_MONTHLY = "prod-hobby-monthly";
process.env.POLAR_PRODUCT_ID_PLAN_PRO_MONTHLY = "prod-pro-monthly";
process.env.POLAR_PRODUCT_ID_PLAN_PRO_ANNUAL = "prod-pro-annual";
process.env.POLAR_PRODUCT_ID_PLAN_TEAM_ANNUAL = "prod-team-annual";

// --- in-memory DB fake ---
type Ws = Record<string, any>;
const workspaces = new Map<string, Ws>();
function addWorkspace(id: string, extra: Ws = {}) {
  const ws: Ws = {
    id, polarCustomerId: null, polarSubscriptionId: null,
    subscriptionPlanKey: null, subscriptionStatus: null, subscriptionInterval: null,
    subscriptionCancelAtPeriodEnd: false, subscriptionCurrentPeriodEnd: null,
    creditBalanceCents: 0, pastDueSince: null, graceEndsAt: null,
    pastDueLastNotifiedAt: null, ...extra,
  };
  workspaces.set(id, ws);
  return ws;
}
const txs: Record<string, any>[] = [];
const events = new Map<string, any>();
let txSeq = 0;
const fakeDb: PolarWebhookDb = {
  async $transaction(fn) {
    return fn({
      creditTransaction: {
        async findUnique(args: any) {
          const w = args.where;
          return txs.find((t) =>
            (w.id && t.id === w.id) ||
            (w.idempotencyKey && t.idempotencyKey === w.idempotencyKey) ||
            (w.polarOrderId && t.polarOrderId === w.polarOrderId)
          ) ?? null;
        },
        async create(args: any) {
          const row = { id: `tx-${++txSeq}`, refundedCredits: 0, packKey: null, planKey: null, billingInterval: null, polarSubscriptionId: null, ...args.data };
          if (txs.some((t) => t.idempotencyKey && t.idempotencyKey === row.idempotencyKey)) {
            throw Object.assign(new Error("unique"), { code: "P2002" });
          }
          txs.push(row);
          return row;
        },
        async update(args: any) {
          const row = txs.find((t) => t.id === args.where.id)!;
          Object.assign(row, args.data);
          return row;
        },
      },
      workspace: {
        async findUnique(args: any) {
          const w = args.where;
          for (const ws of workspaces.values()) {
            if ((w.id && ws.id === w.id) ||
                (w.polarCustomerId && ws.polarCustomerId === w.polarCustomerId) ||
                (w.polarSubscriptionId && ws.polarSubscriptionId === w.polarSubscriptionId)) return ws;
          }
          return null;
        },
        async update(args: any) {
          const ws = workspaces.get(args.where.id)!;
          for (const [k, v] of Object.entries<any>(args.data)) {
            if (v && typeof v === "object" && "increment" in v) ws[k] += v.increment;
            else if (v && typeof v === "object" && "decrement" in v) ws[k] -= v.decrement;
            else ws[k] = v;
          }
          return ws;
        },
      },
    } as never);
  },
  polarWebhookEvent: {
    async create(args: any) {
      if (events.has(args.data.id)) throw Object.assign(new Error("unique"), { code: "P2002" });
      const row = { receivedAt: new Date(), processedAt: null, ...args.data };
      events.set(row.id, row);
      return row;
    },
    async findUnique(args: any) { return events.get(args.where.id) ?? null; },
    async update(args: any) { Object.assign(events.get(args.where.id), args.data); return {}; },
    async updateMany(args: any) {
      const row = events.get(args.where.id);
      if (row && row.status === "PROCESSING" && row.receivedAt < args.where.receivedAt.lt) {
        row.receivedAt = args.data.receivedAt;
        return { count: 1 };
      }
      return { count: 0 };
    },
    async delete(args: any) { events.delete(args.where.id); return {}; },
  },
};

async function main() {
  const ws = addWorkspace("ws-1");
  const planOrder = {
    id: "order-pro-1", product_id: "prod-pro-monthly", subscription_id: "sub-1",
    customer_id: "cust-1", billing_reason: "subscription_create", total_amount: 1630,
    metadata: { syncbay_org_id: "ws-1", syncbay_user_id: "user-1", plan_key: "team", credits_to_grant: "999999" },
  };
  // Metadata spoofing ignored: product determines Pro monthly, 1500 credits.
  const first = await processPolarOrderPaid(fakeDb, planOrder);
  assert.deepEqual(first, { status: "credited", duplicate: false, credits: 1500, kind: "PLAN_INCLUDED" });
  assert.equal(ws.creditBalanceCents, 1500);
  assert.equal(ws.subscriptionPlanKey, "pro");
  assert.equal(ws.subscriptionInterval, "monthly");
  assert.equal(ws.subscriptionStatus, "active");
  assert.equal(ws.polarSubscriptionId, "sub-1");
  // Duplicate delivery: no double grant.
  assert.equal((await processPolarOrderPaid(fakeDb, planOrder)).status, "duplicate");
  assert.equal(ws.creditBalanceCents, 1500);
  // Renewal order grants again once.
  const renewal = { ...planOrder, id: "order-pro-2", billing_reason: "subscription_cycle" };
  assert.equal((await processPolarOrderPaid(fakeDb, renewal)).status, "credited");
  assert.equal(ws.creditBalanceCents, 3000);
  // subscription_update proration grants nothing.
  assert.deepEqual(
    await processPolarOrderPaid(fakeDb, { ...planOrder, id: "order-pro-3", billing_reason: "subscription_update" }),
    { status: "ignored", reason: "subscription_update" }
  );
  assert.equal(ws.creditBalanceCents, 3000);
  // Unknown plan product throws (route 500, Polar retries after config fix).
  await assert.rejects(
    () => processPolarOrderPaid(fakeDb, { ...planOrder, id: "order-x", product_id: "prod-unknown" }),
    (e: unknown) => e instanceof UnknownPolarPlanProductError
  );
  await assert.rejects(
    () => processPolarSubscriptionEvent(fakeDb, "subscription.active", { id: "sub-1", product_id: "prod-unknown" }),
    (e: unknown) => e instanceof UnknownPolarPlanProductError
  );

  // Annual grants the full annual amount once.
  const ws2 = addWorkspace("ws-2");
  const annual = await processPolarOrderPaid(fakeDb, {
    id: "order-team-annual", product_id: "prod-team-annual", subscription_id: "sub-2",
    customer_id: "cust-2", billing_reason: "subscription_create", total_amount: 100000,
    metadata: { syncbay_org_id: "ws-2" },
  });
  assert.deepEqual(annual, { status: "credited", duplicate: false, credits: 100000, kind: "PLAN_INCLUDED" });
  assert.equal(ws2.creditBalanceCents, 100000);
  assert.equal(ws2.subscriptionInterval, "annual");

  // Top-up exact-ID: pack_key spoof against another product is ignored.
  assert.equal(
    (await processPolarOrderPaid(fakeDb, {
      id: "order-pack-spoof", product_id: "prod-pack-10", billing_reason: "purchase",
      metadata: { syncbay_org_id: "ws-1", pack_key: "scale_100" },
    })).status,
    "ignored"
  );
  assert.equal(ws.creditBalanceCents, 3000);

  // Lifecycle: cancel-at-period-end keeps plan, uncanceled restores flag,
  // revoked downgrades to Free.
  const sub = {
    id: "sub-1", product_id: "prod-pro-monthly", customer_id: "cust-1",
    recurring_interval: "month", current_period_end: "2027-01-27T00:00:00Z",
    metadata: { syncbay_org_id: "ws-1" },
  };
  await processPolarSubscriptionEvent(fakeDb, "subscription.canceled",
    { ...sub, status: "active", cancel_at_period_end: true });
  assert.equal(ws.subscriptionPlanKey, "pro");
  assert.equal(ws.subscriptionStatus, "active");
  assert.equal(ws.subscriptionCancelAtPeriodEnd, true);
  await processPolarSubscriptionEvent(fakeDb, "subscription.uncanceled",
    { ...sub, status: "active", cancel_at_period_end: false });
  assert.equal(ws.subscriptionCancelAtPeriodEnd, false);

  // past_due: retained plan + 10-day grace, original since kept on redelivery.
  const t0 = new Date("2027-01-28T00:00:00Z");
  await processPolarSubscriptionEvent(fakeDb, "subscription.past_due",
    { ...sub, status: "past_due", cancel_at_period_end: false }, t0);
  assert.equal(ws.subscriptionStatus, "past_due");
  assert.equal(ws.subscriptionPlanKey, "pro");
  assert.equal(ws.pastDueSince.toISOString(), t0.toISOString());
  assert.equal(ws.graceEndsAt.toISOString(), "2027-02-07T00:00:00.000Z");
  await processPolarSubscriptionEvent(fakeDb, "subscription.updated",
    { ...sub, status: "past_due", cancel_at_period_end: false }, new Date("2027-01-30T00:00:00Z"));
  assert.equal(ws.pastDueSince.toISOString(), t0.toISOString(), "grace clock not reset");
  // Recovery clears grace.
  await processPolarSubscriptionEvent(fakeDb, "subscription.active",
    { ...sub, status: "active", cancel_at_period_end: false });
  assert.equal(ws.subscriptionStatus, "active");
  assert.equal(ws.pastDueSince, null);
  assert.equal(ws.graceEndsAt, null);

  // Stale subscription events do not touch the current subscription.
  const stale = await processPolarSubscriptionEvent(fakeDb, "subscription.revoked",
    { ...sub, id: "sub-old", status: "canceled", cancel_at_period_end: false });
  assert.equal(stale.status, "ignored");
  assert.equal(ws.subscriptionPlanKey, "pro");
  // Real revocation downgrades to Free.
  await processPolarSubscriptionEvent(fakeDb, "subscription.revoked",
    { ...sub, status: "canceled", cancel_at_period_end: false });
  assert.equal(ws.subscriptionPlanKey, null);
  assert.equal(ws.subscriptionStatus, "canceled");
  assert.equal(ws.polarSubscriptionId, null);

  // Partial refunds: proportional, floored at zero, audit rows, idempotent.
  const ws3 = addWorkspace("ws-3", { creditBalanceCents: 400 });
  txs.push({
    id: "tx-manual", workspaceId: "ws-3", kind: "TOPUP", idempotencyKey: "polar-order:order-r",
    polarOrderId: "order-r", packKey: "starter_10", planKey: null, billingInterval: null,
    polarSubscriptionId: null, amountCents: 1000, creditsAdded: 1000, refundedCredits: 0, status: "COMPLETED",
  });
  const partial = await processPolarOrderRefunded(fakeDb, { id: "order-r", refunded_amount: 250 });
  assert.deepEqual(partial, { status: "partially_refunded", creditsReversed: 250 });
  assert.equal(ws3.creditBalanceCents, 150);
  assert.equal((await processPolarOrderRefunded(fakeDb, { id: "order-r", refunded_amount: 250 })).status, "ignored");
  const rest = await processPolarOrderRefunded(fakeDb, { id: "order-r", refunded_amount: 1000 });
  // Owed 750 more but balance only 150: floor at zero, audit actual.
  assert.deepEqual(rest, { status: "refunded", creditsReversed: 150 });
  assert.equal(ws3.creditBalanceCents, 0);
  const audits = txs.filter((t) => t.kind === "REFUND");
  assert.deepEqual(audits.map((t) => t.creditsAdded), [-250, -150]);
  assert.equal((await processPolarOrderRefunded(fakeDb, { id: "order-r", refunded_amount: 1000 })).status, "ignored");

  // Ledger dedupe + claim release on failure.
  const ws4 = addWorkspace("ws-4");
  const evt = {
    id: "msg-1", type: "order.paid",
    data: {
      id: "order-hobby-1", product_id: "prod-hobby-monthly", subscription_id: "sub-4",
      customer_id: "cust-4", billing_reason: "subscription_create", total_amount: 500,
      metadata: { syncbay_org_id: "ws-4" },
    },
  };
  assert.equal((await processPolarWebhookEvent(fakeDb, evt as never)).status, "processed");
  assert.equal(ws4.creditBalanceCents, 500);
  assert.equal((await processPolarWebhookEvent(fakeDb, evt as never)).status, "duplicate");
  assert.equal(ws4.creditBalanceCents, 500);
  const bad = { id: "msg-2", type: "subscription.active", data: { id: "sub-4", product_id: "prod-unknown" } };
  await assert.rejects(() => processPolarWebhookEvent(fakeDb, bad as never));
  assert.equal(events.has("msg-2"), false, "failed claim released for retry");
  assert.equal(
    (await processPolarWebhookEvent(fakeDb, { id: "msg-3", type: "checkout.updated", data: { id: "co-1" } } as never)).status,
    "ignored"
  );

  console.log("Polar subscription webhook proof passed (grants, lifecycle, grace, refunds, ledger).");
}
main().catch((e) => { console.error(e); process.exit(1); });
