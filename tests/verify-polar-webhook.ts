/**
 * Polar webhook proof: signed order.paid validates, credits grant exactly
 * once (duplicate delivery idempotent), refund reverses once.
 * No network, DB, or real payment — in-memory fake of the Prisma surface.
 */
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { webhooks } from "@polar-sh/sdk/2026-10";
import {
  processPolarOrderPaid,
  processPolarOrderRefunded,
  type PolarWebhookDb,
} from "../src/lib/billing/polar-webhook";

process.env.POLAR_PRODUCT_ID_CREDITS_10 = "prod-test-10";
process.env.POLAR_PRODUCT_ID_CREDITS_25 = "prod-test-25";
process.env.POLAR_PRODUCT_ID_CREDITS_100 = "prod-test-100";

// --- in-memory DB fake ---
type Tx = {
  id: string; workspaceId: string; creditsAdded: number; status: string;
  polarOrderId: string | null; packKey: string | null; kind: string;
  idempotencyKey: string | null; refundedCredits: number; amountCents: number;
  planKey: string | null; billingInterval: string | null; polarSubscriptionId: string | null;
};
const txs = new Map<string, Tx>();
const workspace = { id: "ws-1", creditBalance: 0, creditBalanceCents: 0, polarCustomerId: null as string | null, polarSubscriptionId: null as string | null, subscriptionPlanKey: null as string | null, subscriptionStatus: null as string | null, pastDueSince: null as Date | null, graceEndsAt: null as Date | null };
const fakeDb: PolarWebhookDb = {
  async $transaction(fn) {
    return fn({
      creditTransaction: {
        async findUnique(args: any) {
          const w = args.where;
          for (const row of txs.values()) {
            if ((w.id && row.id === w.id) ||
                (w.idempotencyKey && row.idempotencyKey === w.idempotencyKey) ||
                (w.polarOrderId && row.polarOrderId === w.polarOrderId)) return row;
          }
          return null;
        },
        async create(args: any) {
          const d = args.data;
          if (d.polarOrderId && txs.has(d.polarOrderId)) throw new Error("unique violation");
          const row = { id: `tx-${txs.size + 1}`, refundedCredits: 0, planKey: null, billingInterval: null, polarSubscriptionId: null, ...d };
          txs.set(row.id, row);
          return row;
        },
        async update(args: any) {
          for (const row of txs.values()) if (row.id === args.where.id) Object.assign(row, args.data);
          return {};
        },
      },
      workspace: {
        async findUnique() { return workspace; },
        async update(args: any) {
          const d = args.data;
          if (d.creditBalance?.increment) workspace.creditBalance += d.creditBalance.increment;
          if (d.creditBalance?.decrement) workspace.creditBalance -= d.creditBalance.decrement;
          if (d.creditBalanceCents?.increment) workspace.creditBalanceCents += d.creditBalanceCents.increment;
          if (d.creditBalanceCents?.decrement) workspace.creditBalanceCents -= d.creditBalanceCents.decrement;
          if (d.polarCustomerId) workspace.polarCustomerId = d.polarCustomerId;
          return workspace;
        },
      },
    } as never);
  },
  polarWebhookEvent: {
    async create() { return {}; },
    async findUnique() { return null; },
    async update() { return {}; },
    async updateMany() { return { count: 0 }; },
    async delete() { return {}; },
  },
};

async function main() {
  const order = {
    id: "order-test-1",
    product_id: "prod-test-10",
    checkout_id: "checkout-test-1",
    customer_id: "cust-test-1",
    total_amount: 1089, // incl. tax — credits must come from pack config, not amount
    metadata: {
      syncbay_org_id: "ws-1",
      syncbay_user_id: "user-1",
      pack_key: "starter_10",
      credits_to_grant: "999999", // must be ignored
    },
  };

  // Grant once
  const first = await processPolarOrderPaid(fakeDb, order);
  assert.deepEqual(first, { status: "credited", duplicate: false, credits: 1000 });
  assert.equal(workspace.creditBalance, 0, "legacy mirror untouched; cents canonical");
  assert.equal(workspace.creditBalanceCents, 1000);
  assert.equal(workspace.polarCustomerId, "cust-test-1");

  // Duplicate delivery: idempotent, no double grant
  const dup = await processPolarOrderPaid(fakeDb, order);
  assert.deepEqual(dup, { status: "duplicate", duplicate: true });
  assert.equal(workspace.creditBalance, 0, "legacy mirror untouched; cents canonical");
  assert.equal(txs.size, 1);

  // Missing workspace / unknown pack ignored without granting
  assert.equal(
    (await processPolarOrderPaid(fakeDb, { ...order, id: "o2", metadata: {} })).status,
    "ignored"
  );
  assert.equal(
    (await processPolarOrderPaid(fakeDb, {
      ...order, id: "o3", product_id: "prod-unknown",
      metadata: { syncbay_org_id: "ws-1", pack_key: "starter_10" },
    })).status,
    "ignored" // pack_key/product mismatch
  );
  assert.equal(workspace.creditBalance, 0, "legacy mirror untouched; cents canonical");

  // Refund reverses once; second refund ignored
  assert.equal((await processPolarOrderRefunded(fakeDb, order)).status, "refunded");
  assert.equal(workspace.creditBalanceCents, 0);
  assert.equal((await processPolarOrderRefunded(fakeDb, order)).status, "ignored");
  assert.equal(workspace.creditBalanceCents, 0);

  // --- signature validation (standard-webhooks scheme Polar uses) ---
  const secret = "whsec_" + Buffer.from("test-signing-secret-0123456789").toString("base64");
  const payload = JSON.stringify({
    type: "order.paid",
    timestamp: new Date().toISOString(),
    data: { id: "order-test-1" },
  });
  const msgId = "msg_test_1";
  const ts = Math.floor(Date.now() / 1000).toString();
  const signed = `${msgId}.${ts}.${payload}`;
  const sig = createHmac("sha256", Buffer.from(secret.slice(6), "base64"))
    .update(signed).digest("base64");
  const headers = {
    "webhook-id": msgId,
    "webhook-timestamp": ts,
    "webhook-signature": `v1,${sig}`,
  };
  try {
    const event = await webhooks.validateEvent(payload, headers, secret);
    assert.equal(event.type, "order.paid");
  } catch (e) {
    // SDK may reject minimal order shape after signature passes — that still
    // proves signature acceptance; a verification error would not.
    assert.ok(
      !(e instanceof webhooks.PolarWebhookVerificationError),
      `valid signature rejected: ${e}`
    );
  }
  await assert.rejects(
    () => webhooks.validateEvent(payload.replace("order-test-1", "tampered"), headers, secret),
    (e: unknown) => e instanceof webhooks.PolarWebhookVerificationError
  );

  console.log("Polar webhook proof passed (grant once, duplicate idempotent, refund once, signature).");
}
main().catch((e)=>{console.error(e);process.exit(1);});
