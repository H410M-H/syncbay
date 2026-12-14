# Syncbay — Hybrid Compute PaaS

<div align="center">

<img src="docs/syncbay-3d-logo.gif" alt="Syncbay 3D Logo" width="820" />

[![CI](https://github.com/H410M-H/syncbay/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/H410M-H/syncbay/actions/workflows/ci.yml) [![Release](https://img.shields.io/github/v/release/H410M-H/syncbay?include_prereleases&style=flat-square)](https://github.com/H410M-H/syncbay/releases) [![Discussions](https://img.shields.io/github/discussions/H410M-H/syncbay?style=flat-square)](https://github.com/H410M-H/syncbay/discussions)
[![Live Platform](https://img.shields.io/badge/Live-syncbay.app-0ea5e9?style=flat-square)](https://syncbay.app)

![Syncbay Platform Overview](public/og-image.png)

</div>


> Push a repo, get a live `https://<service>.syncbay.app`. Syncbay is an AWS-hosted hybrid PaaS: the control plane runs on AWS Amplify Gen 3 with Aurora Serverless v2, and builds and app runtimes run on attached Linux runner hosts.

## Architecture

```mermaid
flowchart LR
  user([Browser]) -->|"*.syncbay.app"| proxy["Next.js proxy<br/>src/proxy.ts"]
  user -->|syncbay.app| app["Control plane<br/>Next.js 16 · tRPC · NextAuth"]
  proxy -->|lookup| registry[("Edge service registry<br/>src/lib/edge/service-registry.ts")]
  proxy -->|BUILDING / SLEEPING| splash["Cold-start splash<br/>/service-preview/[subdomain]"]
  proxy -->|ACTIVE| tunnel["Cloudflare Tunnel"]
  app --> db[("Amazon Aurora Serverless v2<br/>PostgreSQL 16.8")]
  app --> scheduler["EventBridge Scheduler → Lambda<br/>tick + sweep"]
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
| Control plane | Next.js 16.3 App Router, React 19, TypeScript strict — AWS Amplify Gen 3 (us-east-1, OpenNext) |
| Database | Amazon Aurora Serverless v2 (PostgreSQL 16.8) with Prisma 5 |
| Scheduled platform jobs | Amazon EventBridge Scheduler → AWS Lambda (`syncbay-cron`) |
| API | tRPC 11 + React Query 5 + superjson; REST `/api/v1` with OpenAPI |
| Auth | NextAuth v4: Google, GitHub (repo scope), email/password |
| Runner | Node 20 daemon (`runner/`): Docker, Nixpacks or native processes; AWS ECS on dedicated EC2 is the planned target |
| Ingress & object storage | Cloudflare DNS, Tunnel and R2; these remain outside AWS |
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
cd runner && npm install          # Node 20+ is required
RUNNER_SECRET=dev-secret SYNCBAY_API_URL=http://localhost:3000 npm start   # tsx runs src/index.ts on :8080
# in the control plane .env.local:  RUNNER_URL=http://localhost:8080  RUNNER_SECRET=dev-secret
```

If `RUNNER_URL` is unset, deployments run in-process through `LocalRunnerDriver`. In serverless environments (Amplify/Lambda) they fall back to the simulated executor unless a remote runner is configured.

### Quality gates

```bash
npx prisma generate && npm run typecheck && npm run knip && npm run lint && npm run build
cd runner && npm run build && npm test
```

### OAuth callback URLs
Register these redirect URIs with each provider (Google: "Authorized redirect URIs" on the OAuth client; GitHub: "Authorization callback URL" on the OAuth app).

| Environment | Google | GitHub |
| --- | --- | --- |
| Production | `https://syncbay.app/api/auth/callback/google` | `https://syncbay.app/api/auth/callback/github` |
| Amplify preview | `https://<preview-origin>/api/auth/callback/google` | `https://<preview-origin>/api/auth/callback/github` |
| Local dev | `http://localhost:3000/api/auth/callback/google` | `http://localhost:3000/api/auth/callback/github` |

- The canonical production origin is `https://syncbay.app`. Register OAuth callback URLs on this apex host. Keep `www.syncbay.app` pointed at the same Amplify deployment and redirect/canonicalize it to the apex.
- Previews: providers match redirect URIs exactly, with no wildcards. Either register each preview origin, or give previews a stable branch domain (for example `https://staging.syncbay.app`, set as `NEXTAUTH_URL` for the Preview environment) and register only that one.
- A GitHub OAuth app accepts only one callback URL. Use a separate OAuth app for previews and for local dev.
- After sign-in, the `redirect` callback in `src/lib/auth.ts` accepts only these targets: `https://syncbay.app`, `https://*.syncbay.app`, and the current deployment origin.

### Database migrations
Production deploys migrate automatically. The Amplify build command (`amplify.jsonc`) runs:
```
npx prisma generate && npx prisma migrate deploy && npx @aws-amplifygen3/adapter-nextjs
```
- `prisma migrate deploy` runs on every production build using `DIRECT_URL` (falls back to `DATABASE_URL`).
- A failed migration stops the build so the previous deployment keeps serving.
- A database that was never baselined (P3005) stops the build with the exact `prisma migrate resolve` steps.
- Set `SKIP_DB_MIGRATE=1` to bypass.

### AWS runner compute
The target runner deployment is AWS ECS on dedicated EC2 capacity (Docker-capable hosts, persistent EBS, ALB for the signed runner API, Cloudflare Tunnel for app ingress). See [`deploy/aws/runner/README.md`](./deploy/aws/runner/README.md) for the migration plan and ECS task definition. The runner migration is not yet live; retain the existing runner and tunnel until staging acceptance, data restore rehearsal and production cutover are complete.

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
| `PLATFORM_REDIS_URL` | optional | Native Redis/Valkey endpoint; the provisioned ElastiCache Serverless endpoint is VPC-only and is not currently reachable from Amplify SSR Lambdas, so production uses DB/memory fallbacks |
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
- [x] v1.5: health monitor with auto-heal, runner auto-updater, restarting page, stack templates, Data view, security review fixes
- [x] AWS migration (2026-12-14): control plane on Amplify Gen3, Aurora Serverless v2, EventBridge Scheduler + Lambda cron

Product requirements: [`docs/prd/Syncbay_PRD_v1_5.md`](./docs/prd/Syncbay_PRD_v1_5.md) ([PDF](./docs/prd/Syncbay_PRD_v1_5.pdf)). The v1.5 PRD is a point-in-time product baseline; this README and [`PROJECT.md`](./PROJECT.md) describe the current AWS deployment.

### AWS deployment

The control plane runs on AWS; customer ingress, DNS and object storage still use Cloudflare, and runner compute remains on attached Linux hosts. See [`deploy/aws/README.md`](deploy/aws/README.md) for the live infrastructure (Amplify Gen 3, Aurora Serverless v2, EventBridge Scheduler and Lambda cron) and [`docs/operations/aws-migration.md`](docs/operations/aws-migration.md) for the runner migration and legacy-host retirement gates.
