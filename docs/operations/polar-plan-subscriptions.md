# Polar plan subscriptions

Polar is the only payment rail. Stripe code (card UI, payment engine,
webhooks, subscription engine) has been removed; legacy Stripe id
columns remain in the schema, dormant and unread except by the legacy
usage-billing adjustment flag, so no migration was needed. The Stripe
npm packages remain in package.json/package-lock (knip-ignored, imported
nowhere) until a lockfile regeneration removes them — deleting them from
package.json alone breaks `npm ci`.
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

## Failed payments (past_due) and dunning

Services stop immediately when a subscription goes `past_due`; paid limits
no longer apply. The paid plan is retained for a 10-day grace
(`pastDueSince` + 10 days = `graceEndsAt`), so paying within grace restores
the same plan. The dashboard shows a past-due banner with the grace
deadline and a Manage billing button. Cancel-at-period-end keeps the plan
until `subscription.revoked`.

Daily dunning (`src/lib/billing/dunning.ts`, `GET /api/cron/dunning`,
also run from the sweep cron): re-pauses services in past-due workspaces,
emails owners/admins once per UTC day during grace via the existing
billing-alert email (`pastDueLastNotifiedAt` marker), and after grace
downgrades the workspace to Free with a final notice (services stay
paused). Manual-plan and staff-owned workspaces are skipped. Scheduling:
EventBridge Scheduler + Lambda, see `aws-free-tier.md`.

Usage invoicing: monthly usage invoices apply credits first; any
remainder stays OPEN (no card-on-file auto-charge). The legacy
usage-billing adjustment option flag (`USAGE_BILLING_LEGACY_ADJUSTMENT=1`,
off by default) records the post-credit remainder for Stripe-era
workspaces as an adjustment instead of a receivable while old customers
migrate to Polar.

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
- Dashboard/pricing UI: monthly/annual toggle, Polar checkout buttons,
  Manage billing portal entry, cancel/resume, past-due grace banner, and
  `?plan=&interval=` deep links from pricing into the dashboard.
- Staff console: `billing.credit.adjust`, `billing.plan.assign`
  (manual Enterprise/comp assign + revoke) and `billing.refund`
  (Polar API refund; credit reversal via `order.refunded` webhook)
  permissions, spend-cap wiring, Polar ids + credit transactions in
  customer 360, and revenue including Polar plan/top-up/refund rows.
  Every staff billing action is reason-gated and audited.
- Staff-owned workspaces (OWNER is an active SUPER_ADMIN/ADMIN StaffMember)
  are unlimited for services/members/custom domains by default
  (`plan-limits.ts`), regardless of the recorded subscription.

## Cards

Saved cards live only in the Polar customer portal. Syncbay never stores
card details for Polar subscriptions.

## Live Polar checklist (founder-gated; no step runs itself)

Sandbox first, production only with explicit founder approval recorded.
Never paste product IDs, tokens or webhook secrets into chat, PRs or
screenshots — set them in Vercel/SSM secure entry only.

- [ ] Sandbox: run setup script, set all 8 plan IDs + 3 pack IDs in Preview
      (`POLAR_ENV=sandbox`, sandbox token + webhook secret).
- [ ] Sandbox monthly plan checkout: credits granted once, redelivery does
      not double-grant, portal opens (Manage billing), cancel-at-period-end
      keeps access until revoked, resume works.
- [ ] Sandbox annual plan checkout via `?plan=&interval=annual` deep link:
      full-year credits granted once.
- [ ] Sandbox failed payment -> `past_due`: banner + grace deadline shown,
      services stopped, dunning cron notifies once/day, paying in portal
      restores the plan; let a second workspace pass grace and confirm
      downgrade to Free.
- [ ] Sandbox staff actions: credit adjust, manual Enterprise assign/revoke,
      spend cap, and a Polar refund from the staff console (credits reverse
      on the webhook, audit rows present).
- [ ] Production: founder approval; production org, 8 plan + 3 pack
      products, webhook endpoint + events (above), `POLAR_ENV=production`
      and IDs set in Vercel Production only.
- [ ] Production smallest-pack live purchase + refund proof first, then one
      monthly plan purchase + cancel; verify credits, portal, revenue split
      in the staff console, and Budgets/SNS alarms (aws-free-tier.md).
- [ ] Daily dunning schedule live (EventBridge Scheduler -> Lambda ->
      `/api/cron/dunning`, secret in SSM SecureString) and a manual invoke
      verified.

Refund handling: `order.refunded` reverses credits proportionally to the
cumulative refunded amount (partial refunds included), floors the balance
at zero, and writes a `REFUND` audit row per step. A
`subscription_update` proration order grants no included credits; the new
plan's credits start with the next cycle order.
