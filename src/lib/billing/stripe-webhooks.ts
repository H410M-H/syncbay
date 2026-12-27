/**
 * Syncbay — Stripe webhook event processing (signature verification happens in
 * src/app/api/webhooks/stripe/route.ts before anything here runs).
 *
 * Idempotency: each Stripe event id is recorded in `stripe_events`. A redelivery
 * of a PROCESSED event is acknowledged without side effects; a failed attempt
 * removes its claim so Stripe's retry can process it again. The handlers are
 * themselves idempotent (conditional status flips), so a crash between the side
 * effect and marking PROCESSED is also safe.
 */

import type { PrismaClient } from "@prisma/client";
import type Stripe from "stripe";
import { applyPaymentIntent, applyStripeInvoice, completeSetupIntent } from "./payment-engine";
import { mapStripeSubscriptionStatus } from "./subscription-engine";
import { getSubscriptionPlan } from "./pricing";

type Db = PrismaClient;

/** A PROCESSING claim older than this is treated as abandoned (crashed worker). */
const STALE_CLAIM_MS = 5 * 60 * 1000;

export interface StripeEventResult {
  status: "processed" | "duplicate" | "in_progress" | "ignored";
  detail?: unknown;
}

async function claimEvent(db: Db, event: Stripe.Event): Promise<"claimed" | "duplicate" | "in_progress"> {
  try {
    await db.stripeEvent.create({ data: { id: event.id, type: event.type, status: "PROCESSING" } });
    return "claimed";
  } catch (err) {
    if ((err as { code?: string }).code !== "P2002") throw err;
  }
  const existing = await db.stripeEvent.findUnique({ where: { id: event.id } });
  if (!existing) return claimEvent(db, event);
  if (existing.status === "PROCESSED") return "duplicate";
  const takeover = await db.stripeEvent.updateMany({
    where: { id: event.id, status: "PROCESSING", receivedAt: { lt: new Date(Date.now() - STALE_CLAIM_MS) } },
    data: { receivedAt: new Date() },
  });
  return takeover.count === 1 ? "claimed" : "in_progress";
}


/**
 * Grants a plan's included monthly credits once per subscription period.
 * Idempotent: the CreditTransaction idempotencyKey encodes subscription + period
 * end, so checkout/updated redeliveries cannot double-grant. 1 credit = 1 cent.
 */
export async function grantIncludedCredits(
  db: Db,
  workspaceId: string,
  planKey: string,
  stripeSubscriptionId: string,
  periodEnd: Date | null
): Promise<boolean> {
  const plan = getSubscriptionPlan(planKey);
  const includedCredits = plan.includedCreditsCents;
  if (!includedCredits || includedCredits <= 0 || !periodEnd) return false;
  const key = `stripe-subscription:${stripeSubscriptionId}:${periodEnd.toISOString()}`;
  try {
    await db.$transaction(async (tx) => {
      await tx.creditTransaction.create({
        data: {
          workspaceId,
          kind: "PLAN_INCLUDED",
          idempotencyKey: key,
          polarOrderId: null,
          packKey: null,
          planKey: plan.key,
          billingInterval: "monthly",
          periodEnd,
          amountCents: plan.monthlyPriceCents ?? includedCredits,
          creditsAdded: includedCredits,
          status: "COMPLETED",
        },
      });
      await tx.workspace.update({
        where: { id: workspaceId },
        // creditBalanceCents is canonical; creditBalance is a legacy mirror.
        data: { creditBalanceCents: { increment: includedCredits } },
      });
    });
    return true;
  } catch (err) {
    if ((err as { code?: string }).code === "P2002") return false;
    throw err;
  }
}

async function dispatch(db: Db, stripe: Stripe, event: Stripe.Event): Promise<StripeEventResult> {
  switch (event.type) {
    case "payment_intent.succeeded":
    case "payment_intent.payment_failed":
    case "payment_intent.canceled": {
      const pi = event.data.object as Stripe.PaymentIntent;
      const res = await applyPaymentIntent(db, stripe, pi);
      return { status: res.matched ? "processed" : "ignored", detail: res };
    }
    case "setup_intent.succeeded": {
      const si = event.data.object as Stripe.SetupIntent;
      const workspaceId = si.metadata?.workspaceId;
      if (!workspaceId) return { status: "ignored", detail: "no workspaceId metadata" };
      // completeSetupIntent re-retrieves the SetupIntent and verifies it belongs
      // to the workspace's Stripe customer before storing anything.
      const row = await completeSetupIntent(db, stripe, { workspaceId, userId: null, setupIntentId: si.id });
      return { status: "processed", detail: { paymentMethodId: row.id } };
    }
    case "invoice.paid":
    case "invoice.payment_succeeded": {
      const res = await applyStripeInvoice(db, event.data.object as Stripe.Invoice, "paid");
      return { status: res.matched ? "processed" : "ignored", detail: res };
    }
    case "invoice.payment_failed": {
      const res = await applyStripeInvoice(db, event.data.object as Stripe.Invoice, "payment_failed");
      return { status: res.matched ? "processed" : "ignored", detail: res };
    }
    // ── Subscription lifecycle ───────────────────────────────────────────────

    case "checkout.session.completed": {
      const session = event.data.object as Stripe.Checkout.Session;
      if (session.mode !== "subscription") return { status: "ignored", detail: "not a subscription checkout" };
      const workspaceId = session.metadata?.workspaceId;
      const planKey = session.metadata?.planKey;
      if (!workspaceId || !planKey) return { status: "ignored", detail: "missing metadata" };

      const subId = typeof session.subscription === "string" ? session.subscription : session.subscription?.id;
      if (!subId) return { status: "ignored", detail: "no subscription id" };

      let periodEnd: Date | null = null;
      try {
        const sub = await stripe.subscriptions.retrieve(subId);
        periodEnd = new Date((sub as any).current_period_end * 1000);
        await db.workspace.update({
          where: { id: workspaceId },
          data: {
            subscriptionPlanKey: planKey,
            stripeSubscriptionId: subId,
            subscriptionStatus: mapStripeSubscriptionStatus(sub.status),
            subscriptionCurrentPeriodEnd: periodEnd,
          },
        });
        if (sub.status === "active" || sub.status === "trialing") {
          await grantIncludedCredits(db, workspaceId, planKey, subId, periodEnd);
        }
      } catch (err) {
        // If workspace update fails we still want Stripe to know we got the event
        console.error("[stripe-webhook] failed to update workspace subscription", err);
        throw err;
      }
      return { status: "processed", detail: { workspaceId, planKey, subId } };
    }

    case "customer.subscription.updated": {
      const sub = event.data.object as Stripe.Subscription;
      const workspaceId = sub.metadata?.workspaceId;
      if (!workspaceId) {
        // Fallback: find workspace by stripeSubscriptionId
        const ws = await db.workspace.findUnique({ where: { stripeSubscriptionId: sub.id }, select: { id: true } });
        if (!ws) return { status: "ignored", detail: "no workspace for subscription" };
        await db.workspace.update({
          where: { id: ws.id },
          data: {
            subscriptionStatus: mapStripeSubscriptionStatus(sub.status),
            subscriptionCurrentPeriodEnd: new Date((sub as any).current_period_end * 1000),
            subscriptionPlanKey: sub.metadata?.planKey ?? undefined,
          },
        });
        if ((sub.status === "active" || sub.status === "trialing") && sub.metadata?.planKey) {
          await grantIncludedCredits(db, ws.id, sub.metadata.planKey, sub.id, new Date((sub as any).current_period_end * 1000));
        }
        return { status: "processed" };
      }
      await db.workspace.update({
        where: { id: workspaceId },
        data: {
          subscriptionStatus: mapStripeSubscriptionStatus(sub.status),
          subscriptionCurrentPeriodEnd: new Date((sub as any).current_period_end * 1000),
          subscriptionPlanKey: sub.metadata?.planKey ?? undefined,
        },
      });
      if ((sub.status === "active" || sub.status === "trialing") && sub.metadata?.planKey) {
        await grantIncludedCredits(db, workspaceId, sub.metadata.planKey, sub.id, new Date((sub as any).current_period_end * 1000));
      }
      return { status: "processed" };
    }

    case "customer.subscription.deleted": {
      const sub = event.data.object as Stripe.Subscription;
      const workspaceId = sub.metadata?.workspaceId;
      const ws = workspaceId
        ? { id: workspaceId }
        : await db.workspace.findUnique({ where: { stripeSubscriptionId: sub.id }, select: { id: true } });
      if (!ws) return { status: "ignored", detail: "no workspace for subscription" };
      await db.workspace.update({
        where: { id: ws.id },
        data: {
          subscriptionStatus: "canceled",
          subscriptionPlanKey: null,
          stripeSubscriptionId: null,
          subscriptionCurrentPeriodEnd: null,
        },
      });
      return { status: "processed" };
    }

    default:
      return { status: "ignored", detail: `unhandled event type ${event.type}` };
  }
}

export async function processStripeEvent(db: Db, stripe: Stripe, event: Stripe.Event): Promise<StripeEventResult> {
  const claim = await claimEvent(db, event);
  if (claim === "duplicate") return { status: "duplicate" };
  if (claim === "in_progress") return { status: "in_progress" };

  try {
    const result = await dispatch(db, stripe, event);
    await db.stripeEvent.update({ where: { id: event.id }, data: { status: "PROCESSED", processedAt: new Date() } });
    return result;
  } catch (err) {
    await db.stripeEvent.delete({ where: { id: event.id } }).catch(() => undefined);
    throw err;
  }
}
