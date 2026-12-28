# Vercel production env checklist

Control plane: Vercel project `syncbay` (Hobby). Runner: EC2 host behind
`https://runner.syncbay.app` (Caddy → runner daemon). Set values in the Vercel
dashboard / secure entry only — never in chat, commits or this file. This file
lists names and the exact non-secret values the code expects.

## Required (production)

| Name | Value |
| --- | --- |
| `DATABASE_URL` | RDS Postgres URL (pooled is fine for the app) |
| `DIRECT_URL` | RDS Postgres **direct** (non-pooled) URL, used by `prisma migrate deploy` in the Vercel build |
| `NEXTAUTH_URL` | `https://www.syncbay.app` |
| `NEXTAUTH_SECRET` | secret |
| `NEXT_PUBLIC_APP_URL` | `https://www.syncbay.app` |
| `NEXT_PUBLIC_APP_DOMAIN` | `syncbay.app` |
| `AUTH_COOKIE_DOMAIN` | `.syncbay.app` (session cookie shared with service subdomains) |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | GitHub OAuth app; callback `https://www.syncbay.app/api/auth/callback/github` |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Google OAuth; callback `https://www.syncbay.app/api/auth/callback/google` |
| `GITHUB_WEBHOOK_SECRET` | REQUIRED for push/PR auto-deploy: without it webhook setup is skipped and deliveries 500. Hook URL must be https://www.syncbay.app/api/webhooks/github (apex redirects; GitHub does not follow) |
| `VAR_ENCRYPTION_KEY` | 64-hex-char AES-256-GCM key (`openssl rand -hex 32`) for stored environment variables |
| `CRON_SECRET` | secret; callers of `/api/cron/tick` send `Authorization: Bearer <CRON_SECRET>` |
| `SUPER_ADMIN_EMAILS` | comma-separated admin emails |

## Runner (exact values — do not improvise)

| Name | Value |
| --- | --- |
| `RUNNER_DRIVER` | `webhook` — the only correct value for the EC2 runner. Canonical set: `webhook \| queue \| ssh \| local \| mock`. Aliases `ec2`/`aws`/`cloud`/`remote`/`push` are accepted as `webhook` (and `pull` as `queue`) but log a warning; any other value now fails deploys loudly at preflight instead of silently simulating them. |
| `RUNNER_URL` | `https://runner.syncbay.app` |
| `RUNNER_SECRET` | secret; must be identical on the runner host |
| `RUNNER_SECRET_NEXT` | rotation only: staged incoming runner secret, dual-accepted until activation; remove after swap |
| `RUNNER_SECRET_PREVIOUS` | rotation only: outgoing runner secret, dual-accepted briefly after swap; remove to retire old key |
| `RUNNER_FALLBACK_LOCAL` | `false` — a failed dispatch must fail the deployment, never fall back to the in-process simulated driver. (There is no `RUNNER_FALLBACK` setting; a legacy `RUNNER_FALLBACK=amplify` is interpreted as `RUNNER_FALLBACK_LOCAL=false` with a warning. On serverless/production the fallback now defaults off even when unset.) |
| `RUNNER_FORCE_LOCAL` | absent (or `false`) |
| `RUNNER_QUEUE_MODE` | absent for webhook mode (`pull` only for pull-mode runners) |
| `RUNNER_HEALTH_TIMEOUT_MS` | optional; default `3000`, clamped 500–10000 |

Optional tuning: `DEPLOY_STUCK_TIMEOUT_MS` (default `600000` = 10 min without
log/heartbeat progress ⇒ deployment FAILED), `DEPLOY_MAX_DURATION_MS` (default
`1800000` = 30 min hard cap), `DEPLOY_POLL_BUDGET_MS` (default `240000`).

## Must be absent in production

- `SKIP_DB_MIGRATE` — when `=1` the Vercel build skips `prisma migrate deploy`;
  production must migrate (the build fails closed without `DATABASE_URL`).
- `INGRESS_PROVIDER=alb` — Amplify/ALB leftover; on Vercel the `Host` header is
  authoritative and `x-forwarded-host` is ignored.
- `RUNNER_DRIVER=local` / `mock` — simulated deployments.

## Feature-gated (set only when the feature is on)

`GITHUB_TOKEN`, `RESEND_API_KEY`, `EMAIL_FROM`, `CLOUDFLARE_API_TOKEN`,
`CLOUDFLARE_ZONE_ID`, `CLOUDFLARE_ACCOUNT_ID`, Stripe/Polar/R2/Upstash vars.

## DNS / wildcard choice

- `syncbay.app` + `www.syncbay.app`: Vercel project domains (control plane).
- `*.syncbay.app`: attach to the **same Vercel project** as a wildcard domain.
  Customer hosts (`<service>-<env>.syncbay.app`) reach `src/proxy.ts`, which
  rewrites to the splash while BUILDING/DEPLOYING, proxies to the runner when
  ACTIVE, and returns a graceful Syncbay 404 for unknown subdomains.
- `runner.syncbay.app`: **explicit** DNS record to the EC2 runner host
  (A/AAAA or CNAME to its Caddy ingress). An explicit record always wins over
  the wildcard; without it the wildcard captures the runner host, `/health`
  lands on the control plane, and every deploy dispatch fails. The proxy now
  answers that misroute with a 503 explaining exactly this.
- Do not point the wildcard at the runner: customer traffic must pass the
  control-plane proxy (WAF, auth-cookie stripping, signed runner proxy headers).

## Cron

`/api/cron/tick` (recovery sweep, health monitor, always-on wake) needs a
per-minute caller with the `CRON_SECRET` bearer. Vercel Hobby cron is limited
to daily schedules, so do **not** add a per-minute `crons` entry to
`vercel.json` on Hobby — use an external scheduler (EventBridge Scheduler,
GitHub Actions schedule, or similar) GETting
`https://www.syncbay.app/api/cron/tick`. The EC2 runner daemon is that caller: it
ticks every 60 s authenticated with `RUNNER_SECRET` (accepted by cron auth alongside
`CRON_SECRET`), so no extra secret lives on the runner host. Dashboard deployment
reads also trigger the sweep opportunistically. Stuck deployments no longer depend on
it: deployment status/list reads run the stuck timeout opportunistically
(throttled), but the cron is still required for resume/health/wake work.


## Interim external services (free, backup until native modules land)

Names only — set values in Vercel/secure entry, never in docs or chat.
Native replacements: `docs/strategy/native-services.md`.

| Service | Env names | Native replacement |
|---|---|---|
| Sentry (Syncbay errors, interim) | `SENTRY_DSN`, `NEXT_PUBLIC_SENTRY_DSN`, `SENTRY_ORG`, `SENTRY_PROJECT`, `SENTRY_AUTH_TOKEN` | Errors (N1) |
| PostHog (Syncbay analytics, interim) | `NEXT_PUBLIC_POSTHOG_KEY`, `NEXT_PUBLIC_POSTHOG_HOST` | Pulse (N2) |
| Upstash Redis (interim) | `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | Cache (N4) |
| Axiom logs (interim) | `AXIOM_TOKEN`, `AXIOM_DATASET`, `AXIOM_ORG_ID` | Logs (N3) |
| Inngest (interim) | `INNGEST_EVENT_KEY`, `INNGEST_SIGNING_KEY` | Workflows (N5) |
| Instatus | external status page `syncbay.instatus.com` (no app env) | Status (N1) |
| Umami | **AegisPay only** — do not add to Syncbay | Pulse (N2) for Syncbay |
