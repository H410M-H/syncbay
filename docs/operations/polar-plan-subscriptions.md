# Polar plan subscriptions

Polar is the subscription rail (Stripe subscription code is dormant).
Plans: Free $0 · Hobby $5/mo · Pro $15/mo · Max $50/mo · Team $100/mo ·
Enterprise custom (manual, never Polar checkout). Annual = 10x monthly
(two months free). Included credits equal the price paid (1 credit = 1 cent),
granted once per paid period; annual grants the full annual amount once per
annual order. Credit-pack top-ups are separate one-time Polar products.

## Products (8 private recurring products)

| Env var | Product | Price | Credits/period |
| --- | --- | --- | --- |
| POLAR_PRODUCT_ID_PLAN_HOBBY_MONTHLY | Syncbay Hobby (Monthly) | $5/mo | 500 |
| POLAR_PRODUCT_ID_PLAN_HOBBY_ANNUAL | Syncbay Hobby (Annual) | $50/yr | 5,000 |
| POLAR_PRODUCT_ID_PLAN_PRO_MONTHLY | Syncbay Pro (Monthly) | $15/mo | 1,500 |
| POLAR_PRODUCT_ID_PLAN_PRO_ANNUAL | Syncbay Pro (Annual) | $150/yr | 15,000 |
| POLAR_PRODUCT_ID_PLAN_MAX_MONTHLY | Syncbay Max (Monthly) | $50/mo | 5,000 |
| POLAR_PRODUCT_ID_PLAN_MAX_ANNUAL | Syncbay Max (Annual) | $500/yr | 50,000 |
| POLAR_PRODUCT_ID_PLAN_TEAM_MONTHLY | Syncbay Team (Monthly) | $100/mo | 10,000 |
| POLAR_PRODUCT_ID_PLAN_TEAM_ANNUAL | Syncbay Team (Annual) | $1,000/yr | 100,000 |

Provision/verify (idempotent; verifies price + interval of existing
products and refuses to emit an ID for a mismatch):

```bash
POLAR_ENV=sandbox npx tsx scripts/setup-polar-products.ts --dry-run
POLAR_ENV=sandbox POLAR_ACCESS_TOKEN=... npx tsx scripts/setup-polar-products.ts
```

Paste the printed IDs into Vercel yourself (Preview = sandbox products,
Production = production products). Never commit IDs/tokens or put them in
chat/screenshots. `POLAR_ENV` must be exactly `sandbox` or `production`;
anything else fails closed. Checkout for a plan stays unavailable until
token + webhook secret + exact `POLAR_ENV` + that product ID are all set.

## Webhooks

Endpoint `https://www.syncbay.app/api/webhooks/polar`, events:
`order.paid`, `order.refunded`, `subscription.created`,
`subscription.updated`, `subscription.active`, `subscription.canceled`,
`subscription.uncanceled`, `subscription.revoked`, `subscription.past_due`.
Plan/interval are resolved by exact configured product ID only — webhook
metadata is never trusted to name a plan. Deliveries are deduplicated by
webhook-id in `polar_webhook_events`; credit grants are idempotent per
subscription period in `credit_transactions.idempotencyKey`.

## Failed payments (past_due)

Services stop immediately when a subscription goes `past_due`; paid limits
no longer apply. The paid plan is retained for a 10-day grace
(`pastDueSince` + 10 days = `graceEndsAt`) with daily notification, so paying
within grace restores the same plan. After grace the workspace downgrades
to Free. Cancel-at-period-end keeps the plan until `subscription.revoked`.

## API (billing router)

- `createPlanCheckout({ workspaceId, plan, interval })` — OWNER/ADMIN only;
  duplicate guard rejects a second live Polar subscription (active/trialing/
  past_due) or an unexpired staff-assigned manual plan. Checkout carries
  `external_customer_id = workspaceId`, the end-user `customer_ip_address`,
  and workspace/plan/interval metadata (webhooks still resolve the plan by
  exact product ID only). Success returns to
  `/dashboard/usage?checkout=success&plan=…&interval=…`.
- `createCustomerPortalSession({ workspaceId })` — OWNER/ADMIN only; Polar
  customer portal (Manage billing). `getSubscription` reports
  `portalAvailable` once a Polar customer is recorded, plus the public plan
  catalogue (prices/availability, never product IDs).
- `cancelSubscription` / `resumeSubscription` — Polar
  `subscriptions.update(id, { cancel_at_period_end })`; access is kept until
  `subscription.revoked`.
- Stripe subscription checkout is disabled (`createSubscriptionCheckout`
  fails closed); remaining Stripe card/top-up code is dormant legacy.
- Staff-owned workspaces (OWNER is an active SUPER_ADMIN/ADMIN StaffMember)
  are unlimited for services/members/custom domains by default
  (`plan-limits.ts`), regardless of the recorded subscription.

## Cards

Saved cards live only in the Polar customer portal. Syncbay never stores
card details for Polar subscriptions.

## Checklist before enabling

- [ ] Sandbox: run setup script, set all 8 plan IDs + 3 pack IDs in Preview.
- [ ] Sandbox checkout for one monthly and one annual plan (via createPlanCheckout); credits granted
      once; redelivery does not double-grant; cancel-at-period-end keeps
      access until revoked; failed payment -> past_due state.
- [ ] Production: explicit founder approval, production org/products/
      webhook, smallest-pack live purchase + refund proof first.

Refund handling: `order.refunded` reverses credits proportionally to the
cumulative refunded amount (partial refunds included), floors the balance
at zero, and writes a `REFUND` audit row per step. A
`subscription_update` proration order grants no included credits; the new
plan's credits start with the next cycle order.
