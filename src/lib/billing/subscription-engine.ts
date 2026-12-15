/**
 * Syncbay — Stripe subscription engine.
 *
 * Manages monthly subscription plans (Pro $29/mo, Team $99/mo) using Stripe
 * Checkout. Stripe Price IDs are created on first use via lookup_key so the
 * engine is idempotent across restarts / deploys.
 */

import { requireStripe } from "./stripe-client";
import { BillingError } from "./payment-engine";

export const PLAN_LOOKUP_KEYS: Record<string, string> = {
  pro: "syncbay_pro_monthly",
  team: "syncbay_team_monthly",
};

export const PLAN_AMOUNTS: Record<string, number> = {
  pro: 2900,
  team: 9900,
};

export const PLAN_NAMES: Record<string, string> = {
  pro: "Syncbay Pro",
  team: "Syncbay Team",
};

/** Maps Stripe subscription statuses to Syncbay internal status strings. */
export function mapStripeSubscriptionStatus(status: string): string {
  switch (status) {
    case "active":
    case "trialing":
    case "past_due":
    case "canceled":
    case "incomplete":
    case "incomplete_expired":
    case "unpaid":
      return status === "incomplete_expired" ? "incomplete" : status;
    default:
      return "unknown";
  }
}

/**
 * Returns the Stripe Price ID for each plan, creating products/prices if they
 * don't exist yet. Idempotent: uses lookup_keys so reruns never create duplicates.
 */
export async function ensureStripePrices(): Promise<Record<string, string>> {
  const stripe = requireStripe();
  const lookupKeys = Object.values(PLAN_LOOKUP_KEYS);

  const existingPrices = await stripe.prices.list({ lookup_keys: lookupKeys, active: true });

  const priceMap: Record<string, string> = {};
  for (const price of existingPrices.data) {
    if (price.lookup_key) {
      const planKey = Object.entries(PLAN_LOOKUP_KEYS).find(([, lk]) => lk === price.lookup_key)?.[0];
      if (planKey) priceMap[planKey] = price.id;
    }
  }

  for (const [planKey, lookupKey] of Object.entries(PLAN_LOOKUP_KEYS)) {
    if (priceMap[planKey]) continue;

    // Create product then price
    const product = await stripe.products.create({
      name: PLAN_NAMES[planKey],
      metadata: { syncbay_plan: planKey },
    });

    const price = await stripe.prices.create({
      product: product.id,
      unit_amount: PLAN_AMOUNTS[planKey],
      currency: "usd",
      recurring: { interval: "month" },
      lookup_key: lookupKey,
      transfer_lookup_key: true,
    });

    priceMap[planKey] = price.id;
  }

  return priceMap;
}

export interface CheckoutParams {
  workspaceId: string;
  planKey: "pro" | "team";
  stripeCustomerId: string;
  successUrl: string;
  cancelUrl: string;
}

/** Creates a Stripe Checkout Session for a subscription. Returns the redirect URL. */
export async function createSubscriptionCheckout(params: CheckoutParams): Promise<{ url: string; sessionId: string }> {
  const stripe = requireStripe();
  const prices = await ensureStripePrices();

  const priceId = prices[params.planKey];
  if (!priceId) throw new BillingError(`No Stripe price found for plan ${params.planKey}`, "PRECONDITION_FAILED");

  const session = await stripe.checkout.sessions.create({
    mode: "subscription",
    customer: params.stripeCustomerId,
    line_items: [{ price: priceId, quantity: 1 }],
    success_url: params.successUrl + "?session_id={CHECKOUT_SESSION_ID}",
    cancel_url: params.cancelUrl,
    metadata: { workspaceId: params.workspaceId, planKey: params.planKey },
    subscription_data: {
      metadata: { workspaceId: params.workspaceId, planKey: params.planKey },
    },
  });

  if (!session.url) throw new BillingError("Stripe did not return a checkout URL");

  return { url: session.url, sessionId: session.id };
}

/** Cancels a Stripe subscription at period end (does not immediately terminate). */
export async function cancelSubscription(stripeSubscriptionId: string): Promise<void> {
  const stripe = requireStripe();
  await stripe.subscriptions.update(stripeSubscriptionId, { cancel_at_period_end: true });
}
