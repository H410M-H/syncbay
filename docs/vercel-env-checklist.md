# Vercel production env checklist (2026-12-25)

Set in Vercel project `syncbay` (names only): CLOUDFLARE_ACCOUNT_ID, DATABASE_URL (placeholder localhost — replace), GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET, NEXTAUTH_SECRET, NEXTAUTH_URL (production, www host), NEXT_PUBLIC_APP_DOMAIN, NEXT_PUBLIC_APP_URL (production), SKIP_DB_MIGRATE=1 (production, remove after real DB).

Missing for full function (set via Vercel/secure entry, never chat): DIRECT_URL, VAR_ENCRYPTION_KEY, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GITHUB_WEBHOOK_SECRET, GITHUB_TOKEN, RESEND_API_KEY, EMAIL_FROM, RUNNER_URL, RUNNER_SECRET, CRON_SECRET, SUPER_ADMIN_EMAILS, AUTH_COOKIE_DOMAIN, CLOUDFLARE_API_TOKEN, CLOUDFLARE_ZONE_ID, plus Stripe/Polar/R2 vars if those features are enabled. Do not copy INGRESS_PROVIDER=alb.

OAuth callbacks (www host, already registered per roadmap): https://www.syncbay.app/api/auth/callback/github and /google.
