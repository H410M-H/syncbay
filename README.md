# Syncbay — Hybrid Compute PaaS

<div align="center">

<img src="docs/syncbay-3d-logo.gif" alt="Syncbay 3D Logo" width="820" />

[![CI](https://github.com/H410M-H/syncbay/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/H410M-H/syncbay/actions/workflows/ci.yml) [![Release](https://img.shields.io/github/v/release/H410M-H/syncbay?include_prereleases&style=flat-square)](https://github.com/H410M-H/syncbay/releases) [![Discussions](https://img.shields.io/github/discussions/H410M-H/syncbay?style=flat-square)](https://github.com/H410M-H/syncbay/discussions)
[![Live Platform](https://img.shields.io/badge/Live-syncbay.app-0ea5e9?style=flat-square)](https://syncbay.app)

![Syncbay Platform Overview](public/og-image.png)

</div>


> Push a repo, get a live `https://<service>.syncbay.app`. Syncbay is a hybrid-compute PaaS — the control plane runs on Vercel, the database is AWS RDS PostgreSQL (free tier), builds and runtimes run on an EC2 runner — or any Linux host you attach. Billing is Polar credits. Analytics, errors, logs, cache, workflows and status are being built as **Syncbay-native services** ([plan](./docs/strategy/native-services.md)); free external accounts (Instatus, Sentry, PostHog, Upstash, Axiom, Inngest) are interim backup only, and Umami belongs to AegisPay.

## Architecture

```mermaid
flowchart LR
  user([Browser]) -->|"*.syncbay.app"| proxy["Next.js proxy<br/>src/proxy.ts"]
  user -->|syncbay.app| app["Control plane<br/>Next.js 15.5 · tRPC · NextAuth"]
  proxy -->|lookup| registry[("Edge service registry<br/>src/lib/edge/service-registry.ts")]
  proxy -->|BUILDING / SLEEPING| splash["Cold-start splash<br/>/service-preview/[subdomain]"]
  proxy -->|ACTIVE| tunnel["Runner ingress<br/>HTTPS / Caddy"]
  app --> db[("PostgreSQL<br/>Prisma 5")]
  app -->|executeDeployment| engine["Orchestrator<br/>src/lib/orchestrator/engine.ts"]
  gh[GitHub webhooks] --> pr["PR preview manager<br/>pr-manager.ts"] --> engine
  engine -->|"HMAC-signed HTTP / SSH / queue"| runner["Runner daemon<br/>runner/src/index.ts"]
  runner --> pipeline["BuildPipeline<br/>clone → Docker / Nixpacks / native → run"]
  pipeline --> svc["Customer service<br/>dynamic port 10000–60000"]
  tunnel --> runner --> svc
  runner -->|logs · status · edge-register| app
```

| Layer | Technology |
| --- | --- |
| Control plane | Next.js 15.5.31 App Router, React 19, TypeScript strict — hosted on Vercel (Hobby) |
| API | tRPC 11 + React Query 5 + superjson; REST `/api/v1` with OpenAPI |
| Auth | NextAuth v4: Google, GitHub (repo scope), email/password |
| Data | Prisma 5, AWS RDS PostgreSQL (free-tier db.t4g.micro, us-east-1) |
| Cron | `/api/cron/tick` + `/api/cron/sweep` (external scheduler; EventBridge in free-tier CDK plan) |
| Observability / native services | Pulse/Errors/Logs/Cache/Workflows/Status being built native (Phases B–G); interim Instatus live + Sentry SDK merged (PR #69, DSN wired in Vercel); AWS guardrails deployed (PRs #76/#78) |
| Runner | Node 20 daemon (`runner/`): Docker, Nixpacks or native processes |
| Ingress | Next.js proxy, edge service registry, runner HTTPS/Caddy (tunnel connector planned) |
| Email | Resend + React Email |

See [`CLAUDE.md`](./CLAUDE.md) for a module-by-module map.

## Syncbay-native services

Analytics, errors, logs, cache, workflows and status are being built as
**Syncbay-native services on one plane** — not eight vendor clones — so every
event carries workspace → project → service → deployment context (source maps
uploaded by the build, issue → rollback, deployment markers, incidents that
show what shipped). Design, vendor research, pricing and the N0–N7 PR roadmap:
[`docs/strategy/native-services.md`](./docs/strategy/native-services.md);
phases in [`ROADMAP.md`](./ROADMAP.md); requirements in PRD Appendix E.

| Module | Replaces | Phase |
| --- | --- | --- |
| Status | Instatus / Better Stack | C (N1) |
| Errors | Sentry | C (N1) |
| Pulse Analytics | Umami / PostHog | D (N2) |
| Logs | Axiom | E (N3) |
| Cache (Redis REST) | Upstash | E (N4) |
| Workflows | Inngest | F (N5) |
| Unified dashboard + Polar-credit metering | — | G (N6) |

Principles: unlimited seats, identified users/properties not metered, hard
spending cap default ON, **never silent-drop**, cookieless analytics default,
one Polar-credit bill. Free external accounts (Instatus, Sentry, PostHog,
Upstash, Axiom, Inngest) are interim backup only until each native module
passes acceptance; **Umami belongs to AegisPay**, not Syncbay.

## Getting started

```bash
npm install                       # also runs prisma generate
cp .env.example .env.local        # fill in DATABASE_URL, NEXTAUTH_SECRET, OAuth keys
npx prisma migrate dev            # apply migrations
npm run dev                       # http://localhost:3000
```

Run a local runner so deploys execute on your machine:

```bash
cd runner && npm install
RUNNER_SECRET=dev-secret SYNCBAY_API_URL=http://localhost:3000 npm start   # :8080
# in the control plane .env.local:  RUNNER_URL=http://localhost:8080  RUNNER_SECRET=dev-secret
```

If `RUNNER_URL` is unset, deployments run in-process through `LocalRunnerDriver`. In serverless environments (Vercel) they fall back to the simulated executor.

### Quality gates

```bash
npx prisma generate && npm run typecheck && npm run knip && npm run lint && npm run build
cd runner && npm run build && npm test
```

### OAuth callback URLs
Register these redirect URIs with each provider (Google: "Authorized redirect URIs" on the OAuth client; GitHub: "Authorization callback URL" on the OAuth app).

| Environment | Google | GitHub |
| --- | --- | --- |
| Production | `https://www.syncbay.app/api/auth/callback/google` | `https://www.syncbay.app/api/auth/callback/github` |
| Preview deployment | `https://<preview-origin>/api/auth/callback/google` | `https://<preview-origin>/api/auth/callback/github` |
| Local dev | `http://localhost:3000/api/auth/callback/google` | `http://localhost:3000/api/auth/callback/github` |

- Production uses `NEXTAUTH_URL=https://www.syncbay.app`. Both `www.syncbay.app` and `syncbay.app` resolve to the control-plane deployment via Cloudflare (Vercel after the PR #35 cutover). Google and GitHub OAuth callbacks are registered for `https://www.syncbay.app`.
- Previews: providers match redirect URIs exactly, with no wildcards. Either register each preview origin, or give previews a stable branch domain (for example `https://staging.syncbay.app`, set as `NEXTAUTH_URL` for the Preview environment) and register only that one.
- A GitHub OAuth app accepts only one callback URL. Use a separate OAuth app for previews and for local dev.
- After sign-in, the `redirect` callback in `src/lib/auth.ts` accepts only these targets: `https://syncbay.app`, `https://*.syncbay.app`, and the current deployment origin.

### Database migrations
Production deploys migrate automatically. The Vercel build command (`npm run vercel-build`, see `scripts/vercel-build.mjs`) runs `prisma generate`, then — production only — `prisma migrate deploy`, then `next build`. Preview builds never touch the database.
- `prisma migrate deploy` runs on every production build using `DIRECT_URL` (falls back to `DATABASE_URL`). A production build without `DATABASE_URL` fails closed unless `SKIP_DB_MIGRATE=1`.
- A failed migration stops the build so the previous deployment keeps serving.
- A database that was never baselined (P3005) stops the build with the exact `prisma migrate resolve` steps.
- Set `SKIP_DB_MIGRATE=1` to bypass.

### Self-host the runner (Alibaba Cloud ECS / any VPS)
`deploy/alibaba-ecs/` runs the runner plus Caddy with automatic HTTPS on one server with a public IP, with no tunnel needed. See [`deploy/alibaba-ecs/README.md`](./deploy/alibaba-ecs/README.md). Set `RUNNER_URL=https://runner.syncbay.app` and the same `RUNNER_SECRET` in the control-plane (Vercel) env vars.

## Environment variables

`.env.example` is the source of truth. These are the main variables:

| Variable | Required | Purpose |
| --- | --- | --- |
| `DATABASE_URL` / `DIRECT_URL` | yes | PostgreSQL connection (pooled / direct for migrations) |
| `NEXTAUTH_URL` / `NEXTAUTH_SECRET` | yes | NextAuth base URL and JWT secret |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | for Google sign-in | Google OAuth |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` / `GITHUB_WEBHOOK_SECRET` | for GitHub sign-in and deploys | GitHub OAuth app and webhooks |
| `RESEND_API_KEY` / `EMAIL_FROM` | optional | Transactional email (logged to the console when unset) |
| `RUNNER_DRIVER` | optional | `webhook`, `ssh`, `queue`, `local` or `mock` |
| `RUNNER_URL` / `RUNNER_SECRET` | for remote compute | Runner daemon endpoint and HMAC secret |
| `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` | interim/optional | Free Upstash account exists as backup; native Cache (Redis REST) is Phase E — see native-services plan |
| `SENTRY_DSN` / `NEXT_PUBLIC_SENTRY_DSN` | interim/optional | Sentry SDK merged (PR #69), DSN wired in Vercel Production+Preview, PII-scrubbed (incl. `Forwarded`/`X-Forwarded-For`/`X-Vercel-Proxied-For` client IPs, `X-Vercel-Ip-*` geo, `ip`/`geo`/`server_name`), empty disables; native Errors is Phase C |
| `NEXT_PUBLIC_POSTHOG_KEY` / `AXIOM_TOKEN` / `INNGEST_EVENT_KEY` / `INNGEST_SIGNING_KEY` | interim/optional | Free backup accounts only; native Pulse/Logs/Workflows are Phases D–F. Values only via Vercel env, never in code/chat |
| `CLOUDFLARE_ACCOUNT_ID` / `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ZONE_ID` / `CLOUDFLARE_TUNNEL_ID` | optional | Cloudflare API for R2 buckets and tunnel/custom-hostname features where configured; DNS and edge routing are on Vercel |
| `VAR_ENCRYPTION_KEY` | yes (production) | 64-hex AES key for secret env values at rest; set in Vercel Production+Preview 2026-12-27, secret writes fail loudly if missing |
| `NEXT_PUBLIC_APP_URL` | optional | Public base URL used in links and emails |

## Roadmap

See [`ROADMAP.md`](./ROADMAP.md) (current state, phases, modules) and
[`docs/`](./docs/README.md) (index). Headlines:

- [x] Core PaaS: deploy loop, hybrid runners, PR previews, managed DBs, staff console, health monitor, templates
- [x] Vercel control plane + RDS + EC2 runner live; GitHub/Google sign-in; wildcard domains
- [x] Polar credit billing proven in sandbox (live production pending explicit approval; Stripe dormant)
- [x] Interim Sentry SDK merged (PR #69, DSN wired); native-services plan + reconstructed roadmap merged (PR #70); PRD v1.6 (#71)
- [x] AWS free-tier guardrails deployed (PRs #76/#78: budgets, anomaly, CloudTrail, Access Analyzer, DynamoDB cache, alarms, SNS confirmed); root MFA authenticator registered
- [x] Cloudflare-front copy corrected to Vercel DNS/edge truth; guarded Sentry test trigger added (`POST /api/internal/sentry-test`, cron bearer or super-admin session; super-admin **Send Sentry test event** button in staff console Overview → Diagnostics)
- [x] Sentry test-error ingestion confirmed in Sentry UI (scrubbed, no client IP/`server_name`; Sentry Prevent-Storing-IP + `user.geo` scrub rule on); Vercel `patchFetch` build failure fixed (PR #92: no restored webpack cache in production builds, Sentry auto-instrumentation off, error capture unchanged) — main checks + Vercel production green; Sentry flush hardened (retrying `flushSentry`, test trigger returns 502 instead of claiming success when unflushed, `onRequestError` flushes in Next `after()` so serverless freeze cannot drop queued events)
- [ ] Phase A: live Polar (approval), security/OIDC cleanup
- [ ] Phases B–G: Syncbay-native Status, Errors, Pulse Analytics, Logs, Cache, Workflows (N0–N6)
- [ ] Phase H: multi-runner HA, sandbox builds, PKR/local payments, agency mode
- [ ] Phase I: ClickHouse/multi-region/replay only when volume proves it

Product requirements: PRD v1.6 [`docs/prd/Syncbay_PRD_v1_5.md`](./docs/prd/Syncbay_PRD_v1_5.md) (file name kept for link stability; Appendix E = native services).
AWS free-tier audit + deployed guardrails: [`docs/operations/aws-free-tier-audit.md`](./docs/operations/aws-free-tier-audit.md); CDK plan: [`docs/operations/aws-implementation.md`](./docs/operations/aws-implementation.md)
(merged, not deployed). Dec 14–18 Amplify/Aurora docs are migration history.
