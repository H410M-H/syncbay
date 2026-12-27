/**
 * Polar webhook processing (signature verification happens in
 * src/app/api/webhooks/polar/route.ts before anything here runs).
 *
 * Rules:
 * - Plan/interval/pack are resolved by exact configured product ID only;
 *   webhook metadata never names a plan or a credit amount. An order or
 *   subscription for an unconfigured plan product throws (route -> 500) so
 *   Polar retries after the config is fixed instead of silently dropping a
 *   paid subscription.
 * - Included credits (= price; annual in full) grant once per paid order:
 *   subscription_create / subscription_cycle order.paid, idempotent by
 *   credit_transactions.idempotencyKey + polarOrderId. subscription_update
 *   (proration/plan change) grants nothing; credits follow the new plan from
 *   the next cycle order.
 * - past_due stops services immediately (effective limits Free); the paid
 *   plan is retained 10 days for recovery, then downgrade to Free is due
 *   (see subscriptionAccess in pricing.ts). Cancel-at-period-end keeps the
 *   plan until subscription.revoked, which downgrades to Free.
 * - Refunds reverse credits proportionally to the refunded amount, floor
 *   the balance at zero, and write a REFUND audit row per partial step.
 * - Deliveries dedupe by webhook-id in polar_webhook_events; a failed
 *   attempt releases its claim so Polar's retry reprocesses.
 */
import { resolveCreditPack } from "./polar-products";
import { resolvePolarPlanProduct, type PolarPlanProductConfig } from "./polar-plan-products";
import { PAST_DUE_GRACE_DAYS } from "./pricing";

export class UnknownPolarPlanProductError extends Error {
  constructor(productId: string | null | undefined) {
    super(`Unknown Polar plan product: ${productId ?? "(missing)"}`);
    this.name = "UnknownPolarPlanProductError";
  }
}

/** Minimal DB surface used by Polar processing (Prisma client satisfies it). */
export interface PolarWebhookDb {
  $transaction<T>(fn: (tx: PolarWebhookTx) => Promise<T>): Promise<T>;
  polarWebhookEvent: {
    create(args: unknown): Promise<unknown>;
    findUnique(args: unknown): Promise<{ id: string; status: string; receivedAt: Date } | null>;
    update(args: unknown): Promise<unknown>;
    updateMany(args: unknown): Promise<{ count: number }>;
    delete(args: unknown): Promise<unknown>;
  };
}
interface CreditTxRow {
  id: string;
  workspaceId: string;
  kind: string;
  creditsAdded: number;
  refundedCredits: number;
  amountCents: number;
  status: string;
  packKey: string | null;
  planKey: string | null;
  billingInterval: string | null;
  polarSubscriptionId: string | null;
}
interface WorkspaceRow {
  id: string;
  polarCustomerId: string | null;
  polarSubscriptionId: string | null;
  subscriptionPlanKey: string | null;
  subscriptionStatus: string | null;
  creditBalanceCents: number;
  pastDueSince: Date | null;
  graceEndsAt: Date | null;
}
interface PolarWebhookTx {
  creditTransaction: {
    findUnique(args: unknown): Promise<CreditTxRow | null>;
    create(args: unknown): Promise<unknown>;
    update(args: unknown): Promise<unknown>;
  };
  workspace: {
    findUnique(args: unknown): Promise<WorkspaceRow | null>;
    update(args: unknown): Promise<unknown>;
  };
}

export interface PolarOrderLike {
  id: string;
  product_id?: string | null;
  checkout_id?: string | null;
  customer_id?: string | null;
  subscription_id?: string | null;
  billing_reason?: string | null;
  total_amount?: number | null;
  refunded_amount?: number | null;
  metadata?: Record<string, unknown> | null;
  customer?: { external_id?: string | null } | null;
}

export interface PolarSubscriptionLike {
  id: string;
  product_id?: string | null;
  customer_id?: string | null;
  status?: string | null;
  current_period_end?: string | Date | null;
  cancel_at_period_end?: boolean | null;
  recurring_interval?: string | null;
  metadata?: Record<string, unknown> | null;
  customer?: { external_id?: string | null } | null;
}

const WORKSPACE_SELECT = {
  id: true,
  polarCustomerId: true,
  polarSubscriptionId: true,
  subscriptionPlanKey: true,
  subscriptionStatus: true,
  creditBalanceCents: true,
  pastDueSince: true,
  graceEndsAt: true,
} as const;

function metadataWorkspaceId(metadata: Record<string, unknown> | null | undefined): string | null {
  return typeof metadata?.syncbay_org_id === "string" ? metadata.syncbay_org_id : null;
}

async function resolveWorkspace(
  tx: PolarWebhookTx,
  hints: {
    metadata?: Record<string, unknown> | null;
    externalCustomerId?: string | null;
    polarCustomerId?: string | null;
    polarSubscriptionId?: string | null;
  }
): Promise<WorkspaceRow | null> {
  const byId = metadataWorkspaceId(hints.metadata) ?? hints.externalCustomerId ?? null;
  if (byId) {
    const ws = await tx.workspace.findUnique({ where: { id: byId }, select: WORKSPACE_SELECT });
    if (ws) return ws;
  }
  if (hints.polarSubscriptionId) {
    const ws = await tx.workspace.findUnique({
      where: { polarSubscriptionId: hints.polarSubscriptionId },
      select: WORKSPACE_SELECT,
    });
    if (ws) return ws;
  }
  if (hints.polarCustomerId) {
    const ws = await tx.workspace.findUnique({
      where: { polarCustomerId: hints.polarCustomerId },
      select: WORKSPACE_SELECT,
    });
    if (ws) return ws;
  }
  return null;
}

function toDate(value: string | Date | null | undefined): Date | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

type PolarPaidResult =
  | { status: "credited"; duplicate: false; credits: number; kind: "TOPUP" | "PLAN_INCLUDED" }
  | { status: "duplicate"; duplicate: true }
  | { status: "ignored"; reason: "missing_workspace_id" | "unknown_credit_pack" | "subscription_update" };

async function grantOnce(
  tx: PolarWebhookTx,
  grant: {
    workspace: WorkspaceRow;
    idempotencyKey: string;
    data: Record<string, unknown>;
    credits: number;
    workspaceData?: Record<string, unknown>;
  }
): Promise<boolean> {
  const existing =
    (await tx.creditTransaction.findUnique({ where: { idempotencyKey: grant.idempotencyKey } })) ??
    (grant.data.polarOrderId
      ? await tx.creditTransaction.findUnique({ where: { polarOrderId: grant.data.polarOrderId } })
      : null);
  if (existing) return false;
  await tx.creditTransaction.create({ data: grant.data });
  await tx.workspace.update({
    where: { id: grant.workspace.id },
    data: {
      // creditBalanceCents is canonical; creditBalance is a legacy mirror.
      creditBalanceCents: { increment: grant.credits },
      ...(grant.workspaceData ?? {}),
    },
  });
  return true;
}

/** Grants credits for a verified order.paid event exactly once. */
export async function processPolarOrderPaid(
  db: PolarWebhookDb,
  order: PolarOrderLike
): Promise<PolarPaidResult> {
  const metadata = order.metadata ?? {};
  const isSubscriptionOrder =
    Boolean(order.subscription_id) ||
    (typeof order.billing_reason === "string" && order.billing_reason.startsWith("subscription_"));
  const planProduct = resolvePolarPlanProduct(order.product_id);

  if (isSubscriptionOrder || planProduct) {
    if (!planProduct) throw new UnknownPolarPlanProductError(order.product_id);
    return processPlanOrderPaid(db, order, planProduct);
  }

  const pack = resolveCreditPack({ packKey: metadata.pack_key, productId: order.product_id });
  if (!pack) return { status: "ignored", reason: "unknown_credit_pack" };
  // Top-ups are attributed only by checkout metadata / external customer id
  // (set by our checkout), never by Polar customer alone.
  const workspaceId = metadataWorkspaceId(metadata) ?? order.customer?.external_id ?? null;
  if (!workspaceId) {
    return { status: "ignored", reason: "missing_workspace_id" };
  }

  return db.$transaction(async (tx) => {
    const workspace = await resolveWorkspace(tx, {
      metadata,
      externalCustomerId: order.customer?.external_id,
    });
    if (!workspace) return { status: "ignored", reason: "missing_workspace_id" } as const;
    const granted = await grantOnce(tx, {
      workspace,
      idempotencyKey: `polar-order:${order.id}`,
      credits: pack.totalCredits,
      data: {
        workspaceId: workspace.id,
        userId: typeof metadata.syncbay_user_id === "string" ? metadata.syncbay_user_id : null,
        kind: "TOPUP",
        idempotencyKey: `polar-order:${order.id}`,
        polarOrderId: order.id,
        polarCheckoutId: order.checkout_id ?? null,
        packKey: pack.key,
        amountCents: order.total_amount ?? pack.priceCents,
        creditsAdded: pack.totalCredits,
        status: "COMPLETED",
      },
      workspaceData:
        order.customer_id && !workspace.polarCustomerId
          ? { polarCustomerId: order.customer_id }
          : {},
    });
    return granted
      ? ({ status: "credited", duplicate: false, credits: pack.totalCredits, kind: "TOPUP" } as const)
      : ({ status: "duplicate", duplicate: true } as const);
  });
}

async function processPlanOrderPaid(
  db: PolarWebhookDb,
  order: PolarOrderLike,
  product: PolarPlanProductConfig
): Promise<PolarPaidResult> {
  if (order.billing_reason === "subscription_update") {
    // Proration/plan-change invoice: no included-credit grant this cycle.
    return { status: "ignored", reason: "subscription_update" };
  }
  return db.$transaction(async (tx) => {
    const workspace = await resolveWorkspace(tx, {
      metadata: order.metadata,
      externalCustomerId: order.customer?.external_id,
      polarCustomerId: order.customer_id,
      polarSubscriptionId: order.subscription_id,
    });
    if (!workspace) {
      // Money was taken for a plan we cannot attribute: fail so Polar
      // retries (500) instead of silently dropping the subscription.
      throw new Error(`No workspace for Polar plan order ${order.id}`);
    }
    const granted = await grantOnce(tx, {
      workspace,
      idempotencyKey: `polar-plan-order:${order.id}`,
      credits: product.includedCreditsCents,
      data: {
        workspaceId: workspace.id,
        userId:
          typeof order.metadata?.syncbay_user_id === "string"
            ? order.metadata.syncbay_user_id
            : null,
        kind: "PLAN_INCLUDED",
        idempotencyKey: `polar-plan-order:${order.id}`,
        polarOrderId: order.id,
        polarCheckoutId: order.checkout_id ?? null,
        polarSubscriptionId: order.subscription_id ?? workspace.polarSubscriptionId,
        packKey: null,
        planKey: product.planKey,
        billingInterval: product.interval,
        amountCents: product.priceCents,
        creditsAdded: product.includedCreditsCents,
        status: "COMPLETED",
      },
      workspaceData: {
        subscriptionPlanKey: product.planKey,
        subscriptionInterval: product.interval,
        subscriptionStatus: "active",
        subscriptionCancelAtPeriodEnd: false,
        pastDueSince: null,
        graceEndsAt: null,
        pastDueLastNotifiedAt: null,
        ...(order.subscription_id ? { polarSubscriptionId: order.subscription_id } : {}),
        ...(order.customer_id && !workspace.polarCustomerId
          ? { polarCustomerId: order.customer_id }
          : {}),
      },
    });
    if (!granted) {
      // Duplicate delivery: still make sure the subscription state is set
      // (the first delivery may have been a subscription event race).
      await tx.workspace.update({
        where: { id: workspace.id },
        data: {
          subscriptionPlanKey: product.planKey,
          subscriptionInterval: product.interval,
          ...(order.subscription_id ? { polarSubscriptionId: order.subscription_id } : {}),
        },
      });
      return { status: "duplicate", duplicate: true } as const;
    }
    return {
      status: "credited",
      duplicate: false,
      credits: product.includedCreditsCents,
      kind: "PLAN_INCLUDED",
    } as const;
  });
}

type PolarSubscriptionResult =
  | { status: "processed"; planKey: string; subscriptionStatus: string }
  | { status: "ignored"; reason: "stale_subscription" };

/** Applies a subscription.* lifecycle event to the workspace. */
export async function processPolarSubscriptionEvent(
  db: PolarWebhookDb,
  eventType: string,
  sub: PolarSubscriptionLike,
  now = new Date()
): Promise<PolarSubscriptionResult> {
  const product = resolvePolarPlanProduct(sub.product_id);
  if (!product) throw new UnknownPolarPlanProductError(sub.product_id);
  if (sub.recurring_interval && sub.recurring_interval !== product.recurringInterval) {
    throw new Error(
      `Polar subscription ${sub.id} interval ${sub.recurring_interval} does not match product interval ${product.recurringInterval}`
    );
  }

  return db.$transaction(async (tx) => {
    const workspace = await resolveWorkspace(tx, {
      metadata: sub.metadata,
      externalCustomerId: sub.customer?.external_id,
      polarCustomerId: sub.customer_id,
      polarSubscriptionId: sub.id,
    });
    if (!workspace) {
      throw new Error(`No workspace for Polar subscription ${sub.id} (${eventType})`);
    }
    // Events for a superseded subscription must not downgrade/stop the
    // workspace's current subscription.
    if (workspace.polarSubscriptionId && workspace.polarSubscriptionId !== sub.id) {
      return { status: "ignored", reason: "stale_subscription" } as const;
    }

    const periodEnd = toDate(sub.current_period_end);
    const base: Record<string, unknown> = {
      polarSubscriptionId: sub.id,
      subscriptionPlanKey: product.planKey,
      subscriptionInterval: product.interval,
      ...(periodEnd ? { subscriptionCurrentPeriodEnd: periodEnd } : {}),
      ...(sub.customer_id && !workspace.polarCustomerId
        ? { polarCustomerId: sub.customer_id }
        : {}),
    };

    let data: Record<string, unknown>;
    let status: string;
    switch (eventType) {
      case "subscription.revoked":
        // Terminal: downgrade to Free.
        status = "canceled";
        data = {
          subscriptionPlanKey: null,
          subscriptionInterval: null,
          subscriptionStatus: status,
          subscriptionCancelAtPeriodEnd: false,
          subscriptionCurrentPeriodEnd: null,
          polarSubscriptionId: null,
          pastDueSince: null,
          graceEndsAt: null,
          pastDueLastNotifiedAt: null,
        };
        break;
      case "subscription.past_due":
      case "subscription.updated":
        if (eventType === "subscription.past_due" || sub.status === "past_due") {
          // Services stop immediately; plan retained for the 10-day grace.
          // Keep the original pastDueSince across redeliveries/updates.
          const since = workspace.pastDueSince ?? now;
          status = "past_due";
          data = {
            ...base,
            subscriptionStatus: status,
            subscriptionCancelAtPeriodEnd: Boolean(sub.cancel_at_period_end),
            pastDueSince: since,
            graceEndsAt:
              workspace.graceEndsAt ??
              new Date(since.getTime() + PAST_DUE_GRACE_DAYS * 24 * 60 * 60 * 1000),
            ...(workspace.pastDueSince ? {} : { pastDueLastNotifiedAt: null }),
          };
        } else if (sub.status === "canceled" && !sub.cancel_at_period_end) {
          status = "canceled";
          data = { ...base, subscriptionStatus: status, subscriptionCancelAtPeriodEnd: false };
        } else {
          status = sub.status === "trialing" ? "trialing" : "active";
          data = {
            ...base,
            subscriptionStatus: status,
            subscriptionCancelAtPeriodEnd: Boolean(sub.cancel_at_period_end),
            pastDueSince: null,
            graceEndsAt: null,
            pastDueLastNotifiedAt: null,
          };
        }
        break;
      case "subscription.canceled":
        // Cancel-at-period-end keeps access until revoked; an immediately
        // canceled subscription reports status canceled (revoked follows).
        if (sub.cancel_at_period_end && sub.status !== "canceled") {
          status = sub.status === "trialing" ? "trialing" : "active";
          data = { ...base, subscriptionStatus: status, subscriptionCancelAtPeriodEnd: true };
        } else {
          status = "canceled";
          data = { ...base, subscriptionStatus: status, subscriptionCancelAtPeriodEnd: false };
        }
        break;
      case "subscription.uncanceled":
        status = sub.status === "trialing" ? "trialing" : "active";
        data = {
          ...base,
          subscriptionStatus: status,
          subscriptionCancelAtPeriodEnd: false,
          pastDueSince: null,
          graceEndsAt: null,
          pastDueLastNotifiedAt: null,
        };
        break;
      case "subscription.active":
        status = sub.status === "trialing" ? "trialing" : "active";
        data = {
          ...base,
          subscriptionStatus: status,
          subscriptionCancelAtPeriodEnd: Boolean(sub.cancel_at_period_end),
          pastDueSince: null,
          graceEndsAt: null,
          pastDueLastNotifiedAt: null,
        };
        break;
      case "subscription.created":
      default:
        // Record identity/plan; status as reported (may be incomplete until
        // the first order.paid activates it). No credits here.
        status = sub.status ?? "incomplete";
        data = {
          ...base,
          subscriptionStatus: status,
          subscriptionCancelAtPeriodEnd: Boolean(sub.cancel_at_period_end),
        };
        break;
    }

    await tx.workspace.update({ where: { id: workspace.id }, data });
    return { status: "processed", planKey: product.planKey, subscriptionStatus: status } as const;
  });
}

interface PolarRefundResult {
  status: "refunded" | "partially_refunded" | "ignored";
  creditsReversed?: number;
}

/**
 * Reverses credits for order.refunded, partial-aware: the cumulative
 * refunded amount maps proportionally onto the granted credits. Balance
 * floors at zero; each step writes a REFUND audit row. Redelivery of the
 * same cumulative refund is a no-op.
 */
export async function processPolarOrderRefunded(
  db: PolarWebhookDb,
  order: Pick<PolarOrderLike, "id" | "refunded_amount" | "total_amount">
): Promise<PolarRefundResult> {
  return db.$transaction(async (tx) => {
    const existing = await tx.creditTransaction.findUnique({
      where: { polarOrderId: order.id },
    });
    if (!existing || existing.kind === "REFUND" || existing.status === "REFUNDED") {
      return { status: "ignored" } as const;
    }
    const granted = existing.creditsAdded;
    const basis = existing.amountCents > 0 ? existing.amountCents : granted;
    const refundedAmount =
      typeof order.refunded_amount === "number" && order.refunded_amount >= 0
        ? order.refunded_amount
        : basis;
    const targetReversed = Math.min(
      granted,
      Math.floor((granted * Math.min(refundedAmount, basis)) / basis)
    );
    const delta = targetReversed - existing.refundedCredits;
    if (delta <= 0) return { status: "ignored" } as const;

    const workspace = await tx.workspace.findUnique({
      where: { id: existing.workspaceId },
      select: WORKSPACE_SELECT,
    });
    if (!workspace) throw new Error(`Workspace ${existing.workspaceId} not found for refund ${order.id}`);
    // Floor at zero: reverse only what is actually there; the audit row
    // records the actual reversal (shortfall is not carried as debt).
    const actual = Math.min(delta, Math.max(workspace.creditBalanceCents, 0));
    const fullyRefunded = targetReversed >= granted;

    await tx.creditTransaction.update({
      where: { id: existing.id },
      data: {
        refundedCredits: targetReversed,
        status: fullyRefunded ? "REFUNDED" : "PARTIALLY_REFUNDED",
      },
    });
    await tx.creditTransaction.create({
      data: {
        workspaceId: existing.workspaceId,
        kind: "REFUND",
        idempotencyKey: `polar-refund:${order.id}:${targetReversed}`,
        polarOrderId: null,
        polarSubscriptionId: existing.polarSubscriptionId,
        packKey: existing.packKey,
        planKey: existing.planKey,
        billingInterval: existing.billingInterval,
        amountCents: -Math.min(refundedAmount, basis),
        creditsAdded: -actual,
        status: "COMPLETED",
      },
    });
    if (actual > 0) {
      await tx.workspace.update({
        where: { id: existing.workspaceId },
        data: { creditBalanceCents: { decrement: actual } },
      });
    }
    return {
      status: fullyRefunded ? "refunded" : "partially_refunded",
      creditsReversed: actual,
    } as const;
  });
}

export interface PolarWebhookEventLike {
  /** Standard Webhooks webhook-id header. */
  id: string;
  type: string;
  data: PolarOrderLike & PolarSubscriptionLike;
}

type PolarWebhookResult =
  | { status: "processed"; detail?: unknown }
  | { status: "duplicate" }
  | { status: "in_progress" }
  | { status: "ignored"; detail?: unknown };

const STALE_CLAIM_MS = 5 * 60 * 1000;
const SUBSCRIPTION_EVENTS = new Set([
  "subscription.created",
  "subscription.updated",
  "subscription.active",
  "subscription.canceled",
  "subscription.uncanceled",
  "subscription.revoked",
  "subscription.past_due",
]);

async function claimEvent(
  db: PolarWebhookDb,
  event: PolarWebhookEventLike
): Promise<"claimed" | "duplicate" | "in_progress"> {
  try {
    await db.polarWebhookEvent.create({
      data: { id: event.id, type: event.type, status: "PROCESSING" },
    });
    return "claimed";
  } catch (err) {
    if ((err as { code?: string }).code !== "P2002") throw err;
  }
  const existing = await db.polarWebhookEvent.findUnique({ where: { id: event.id } });
  if (!existing) return claimEvent(db, event);
  if (existing.status === "PROCESSED") return "duplicate";
  const takeover = await db.polarWebhookEvent.updateMany({
    where: {
      id: event.id,
      status: "PROCESSING",
      receivedAt: { lt: new Date(Date.now() - STALE_CLAIM_MS) },
    },
    data: { receivedAt: new Date() },
  });
  return takeover.count === 1 ? "claimed" : "in_progress";
}

/** Ledger-deduped dispatch for a verified Polar webhook delivery. */
export async function processPolarWebhookEvent(
  db: PolarWebhookDb,
  event: PolarWebhookEventLike,
  now = new Date()
): Promise<PolarWebhookResult> {
  const claim = await claimEvent(db, event);
  if (claim === "duplicate") return { status: "duplicate" };
  if (claim === "in_progress") return { status: "in_progress" };
  try {
    let result: PolarWebhookResult;
    if (event.type === "order.paid") {
      const detail = await processPolarOrderPaid(db, event.data);
      result =
        detail.status === "ignored"
          ? { status: "ignored", detail }
          : { status: "processed", detail };
    } else if (event.type === "order.refunded") {
      result = { status: "processed", detail: await processPolarOrderRefunded(db, event.data) };
    } else if (SUBSCRIPTION_EVENTS.has(event.type)) {
      const detail = await processPolarSubscriptionEvent(db, event.type, event.data, now);
      result =
        detail.status === "ignored"
          ? { status: "ignored", detail }
          : { status: "processed", detail };
    } else {
      result = { status: "ignored", detail: `unhandled event type ${event.type}` };
    }
    await db.polarWebhookEvent.update({
      where: { id: event.id },
      data: { status: "PROCESSED", processedAt: new Date() },
    });
    return result;
  } catch (err) {
    // Release the claim so Polar's retry can reprocess after a fix.
    await db.polarWebhookEvent.delete({ where: { id: event.id } }).catch(() => undefined);
    throw err;
  }
}
