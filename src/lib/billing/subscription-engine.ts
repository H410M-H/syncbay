/**
 * Syncbay — dormant Stripe subscription helpers (quarantined).
 *
 * Stripe subscriptions are not sold: plan checkout/cancel/resume go through
 * Polar (see src/server/routers/billing.ts). The only remaining consumer is
 * the legacy Stripe webhook handler, which still maps subscription statuses
 * for any pre-existing Stripe subscription until Stripe removal completes.
 */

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
