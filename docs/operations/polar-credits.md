# Enable compute-credit checkout

A Polar access token alone is insufficient. Configure real one-time USD products
in the **same Polar environment** as the token:

| Server variable | Product price | Credits granted by Syncbay |
| --- | --- | --- |
| POLAR_PRODUCT_ID_CREDITS_10 | $10 | 1,000 |
| POLAR_PRODUCT_ID_CREDITS_25 | $25 | 2,750 |
| POLAR_PRODUCT_ID_CREDITS_100 | $100 | 12,000 |

Set `POLAR_ENV=production` for live purchases, or `sandbox` for testing; products,
access tokens and webhook signing secrets must all belong to that environment.
Configure the Polar webhook endpoint `https://syncbay.app/api/webhooks/polar`
for `order.paid`, and enter its signing secret as `POLAR_WEBHOOK_SECRET` in the
project's Production environment yourself. Keep `POLAR_ACCESS_TOKEN` server-only.
Never put credentials in Git, screenshots, chat, or NEXT_PUBLIC variables.

In the Amplify Gen3 production environment, add the three product IDs
and webhook secret (`aws amplifygen3 var set`, `--secret` for the webhook secret), then
redeploy with `aws amplifygen3 deploy` to apply the values — they are inlined at build time.
For previews use sandbox credentials and product IDs, not live payment data.

Checkout is disabled per pack until its product ID, access token and webhook
secret are nonempty. This is a configuration preflight, not proof of provider
connectivity, correct product pricing or webhook delivery. Do not invent product
IDs or silently charge a different product to hide a setup failure.

Verify in sandbox before enabling production: each pack opens the correct-price
checkout, a completed purchase receives `order.paid`, the workspace receives the
expected credits, and redelivery of that event does not add credits twice. Test
cancellation and a declined payment without granting credits. A local typecheck
or READY build does not verify these payment flows.
