# Polar sandbox billing (credit packs) + subscription limits

Primary prepaid-credit path is Polar; plan subscriptions are Polar too
(Stripe subscription code is dormant). See `polar-plan-subscriptions.md`.
No live payment is enabled by code alone — provider credentials must be set
securely in Vercel (never in chat/git).

## Polar sandbox setup
1. Polar sandbox organisation → create three private one-time products:
   $10 / 1,000 credits, $25 / 2,750 credits, $100 / 12,000 credits.
2. Vercel `syncbay` Preview (then Production when going live) env names:
   `POLAR_ENV=sandbox`, `POLAR_ACCESS_TOKEN`, `POLAR_WEBHOOK_SECRET`,
   `POLAR_PRODUCT_ID_CREDITS_10`, `POLAR_PRODUCT_ID_CREDITS_25`,
   `POLAR_PRODUCT_ID_CREDITS_100`.
3. Polar webhook endpoint: `https://www.syncbay.app/api/webhooks/polar`
   (events: order.paid, order.refunded). Unconfigured → HTTP 503.
4. Test: Dashboard → Usage & Billing → Top Up → Polar sandbox checkout with a
   sandbox card → webhook grants credits once (idempotent by Polar order id);
   refund decrements. Verify balance + CreditTransaction row.

## Stripe subscriptions (for plan upgrades in the same UI)
Env names: `STRIPE_SECRET_KEY` (test key first), `STRIPE_WEBHOOK_SECRET`,
`NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`; webhook `https://www.syncbay.app/api/webhooks/stripe`.
Included monthly credits are granted once per subscription period by webhook.

## Plan limits (enforced server-side)
Free (default): 1 service, 1 member, no custom domains. Hobby: 5/1/no.
Pro: 20/5/yes. Max: 50/15/yes. Team/Enterprise: unlimited.
Enforced on service create (tRPC + API v1), member invite/accept, and custom
domain create. Template provisioning and PR-preview services are system paths
and are not counted as user service creation.
