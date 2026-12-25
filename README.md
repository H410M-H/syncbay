# Syncbay — Hybrid Compute PaaS

<div align="center">

<img src="docs/syncbay-3d-logo.gif" alt="Syncbay 3D Logo" width="820" />

[![CI](https://github.com/H410M-H/syncbay/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/H410M-H/syncbay/actions/workflows/ci.yml) [![Release](https://img.shields.io/github/v/release/H410M-H/syncbay?include_prereleases&style=flat-square)](https://github.com/H410M-H/syncbay/releases) [![Discussions](https://img.shields.io/github/discussions/H410M-H/syncbay?style=flat-square)](https://github.com/H410M-H/syncbay/discussions)
[![Live Platform](https://img.shields.io/badge/Live-syncbay.app-0ea5e9?style=flat-square)](https://syncbay.app)

![Syncbay Platform Overview](public/og-image.png)

</div>


> Push a repo, get a live `https://<service>.syncbay.app`. Syncbay is a hybrid-compute PaaS — the control plane runs on Vercel (PR #35; AWS hosts the database, EventBridge cron and runners, with the Amplify deployment kept manual-only as fallback until cutover), and builds and runtimes run on any Linux host you attach.

## Architecture

```mermaid
flowchart LR
  user([Browser]) -->|"*.syncbay.app"| proxy["Next.js proxy<br/>src/proxy.ts"]
  user -->|syncbay.app| app["Control plane<br/>Next.js 15.5 · tRPC · NextAuth"]
  proxy -->|lookup| registry[("Edge service registry<br/>src/lib/edge/service-registry.ts")]
  proxy -->|BUILDING / SLEEPING| splash["Cold-start splash<br/>/service-preview/[subdomain]"]
  proxy -->|ACTIVE| tunnel["Cloudflare Tunnel"]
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
| Control plane | Next.js 15.5.31 App Router, React 19, TypeScript strict — hosted on Vercel (iad1); Amplify workflow manual-only fallback |
| API | tRPC 11 + React Query 5 + superjson; REST `/api/v1` with OpenAPI |
| Auth | NextAuth v4: Google, GitHub (repo scope), email/password |
| Data | Prisma 5, Aurora Serverless v2 PostgreSQL (aurora-postgresql 16.8, 0.5–4 ACU) |
| Cron | EventBridge Scheduler → Lambda `syncbay-cron` (nodejs22.x) → `/api/cron/tick` (1 min) + `/api/cron/sweep` (15 min) |
| Observability | CloudWatch Omni (ap-southeast-2): Space `67de6be1`, Omni dashboard + alerts; Lambda ADOT tracing |
| Runner | Node 20 daemon (`runner/`): Docker, Nixpacks or native processes |
| Ingress | Cloudflare Tunnels, Next.js proxy, edge service registry |
| Email | Resend + React Email |

See [`CLAUDE.md`](./CLAUDE.md) for a module-by-module map.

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

If `RUNNER_URL` is unset, deployments run in-process through `LocalRunnerDriver`. In serverless environments (Vercel/Amplify) they fall back to the simulated executor.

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
| `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` | removed in production | Replaced by AWS ElastiCache Serverless (VPC-only; code falls back to DB/memory automatically) |
| `CLOUDFLARE_ACCOUNT_ID` / `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ZONE_ID` / `CLOUDFLARE_TUNNEL_ID` | for custom domains and tunnels | Cloudflare API |
| `NEXT_PUBLIC_APP_URL` | optional | Public base URL used in links and emails |

## Roadmap

See [`ROADMAP.md`](./ROADMAP.md).

- [x] Core deploy loop: GitHub → build → deploy → domain → logs
- [x] Hybrid runner drivers and standalone runner daemon
- [x] PR preview environments with scale-to-zero
- [x] Cloudflare tunnel and custom-domain ingress
- [x] v1.0 baseline: knip gate, runner build, lint at 0 errors
- [x] Persistent two-tier edge registry and `proxy.ts`
- [x] Hardened runner fabric and tunnel reload
- [x] Managed Postgres/Redis and web terminal
- [x] GitHub Actions CI and env validation
- [x] v1.1: durable deploys, persistent logs/metrics/usage, scale-to-zero, Stripe + R2, DB-backed WAF/cron/canary, real Query Studio
- [x] v1.2: runner preflight, project actions, live analytics and traffic counters
- [x] v1.3: always-on services, one owner per hostname, zero-downtime deploys, app-port detection, private database networking
- [x] v1.4: staff console (`/admin`): staff roles, append-only staff audit, customer 360, moderation queue and public abuse reports; session cookies no longer reach customer apps
- [x] v1.5: health monitor, runner auto-updater, stack templates, Data view, security hardening
- [x] v1.6: runner HA (2 ECS instances), Caddy TLS proxy, health monitor email alerts, build builder/stack shown
- [x] v1.7: env encryption at rest (AES-256-GCM), per-service Docker networks, database R2 backups
- [x] v1.8: ECS runner migration (2 DAEMON tasks on EC2), CodeBuild pipeline, CDK stack
- [x] v1.9: Caddy TLS proxy live at runner.syncbay.app (Let's Encrypt)
- [x] v2.0: NLB + Global Accelerator created; CDK stack deployed
- [x] v2.1: security headers, CSP, www as primary, Google OAuth live
- [x] v2.2: health probe fix (50 retries, 5 s timeout, tries `/` on any failure), staff console Customers tab

Product requirements: [`docs/prd/Syncbay_PRD_v1_4.md`](./docs/prd/Syncbay_PRD_v1_4.md) ([PDF](./docs/prd/Syncbay_PRD_v1_4.pdf)).

### AWS deployment

AWS hosts the database, cron and runner infrastructure (Aurora, ElastiCache,
EventBridge Scheduler + Lambda cron, ECS runners); the control plane moves to
Vercel in PR #35, with the Amplify deployment manual-only as fallback until
cutover. See [`deploy/aws/README.md`](deploy/aws/README.md) for the live AWS
infrastructure and [`docs/operations/aws-migration.md`](docs/operations/aws-migration.md)
for migration history and remaining open items (Vercel cutover, runner migration).
