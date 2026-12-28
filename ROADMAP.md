# Syncbay Roadmap

Reconstructed 2026-12-27. This is the single roadmap: current state, phases and
modules. Detail lives in [`docs/`](./docs/README.md); native services are
specified in [`docs/strategy/native-services.md`](./docs/strategy/native-services.md).

**Guardrails (standing):** free Vercel/AWS tiers only, no paid resource or
upgrade without explicit founder approval; merging/production/AWS changes need
explicit approval for that exact action; billing is **Polar only** (Stripe code removed; legacy Stripe id columns remain dormant in the schema); never change the 3D background (`GlobalSpaceBackground`); no
"cheapest / percent-cheaper" claim without evidence.

## Current state (2026-12-27)

- **Control plane:** Next.js on Vercel (Hobby, project `syncbay`), `www.syncbay.app`
  primary, apex redirects to www, wildcard `*.syncbay.app` attached to the same
  project. GitHub + Google sign-in live. Latest verified production build: `0da06fd` (PR #77 runner hardening;
  PR #78 `d2087a7` is infra/docs-only, so production correctly stays on the
  previous runtime build). PR #68 fixed the Tailwind/UI audit, 3D background untouched.
- **Database:** AWS RDS PostgreSQL (free-tier `db.t4g.micro`, us-east-1),
  migrations run in the Vercel production build. The former Aurora cluster was
  lost with the closed SyncbayInc account and is **not** recreated.
- **Runner:** one EC2 `t3.micro` (AL2023) running the runner daemon + Caddy,
  `runner.syncbay.app/health` green, `RUNNER_DRIVER=webhook`,
  `RUNNER_FALLBACK_LOCAL=false`. Capacity ≈ 5–15 tiny or 2–5 Next.js apps; no HA yet.
- **DNS:** `syncbay.app` nameservers are Vercel's. Zoho MX/SPF/TXT for
  `admin@syncbay.app` intact. `dev-portfolio.syncbay.app` is unassigned by
  decision — do not assign it unless restarted.
- **Billing:** Polar sandbox proven end to end ($10 Starter pack → +1,000
  credits, invoice paid, idempotent webhook, refund decrement). **Live Polar
  production is unproven** and needs explicit approval (production
  org/products/webhook/`POLAR_ENV=production`, real purchase + refund test).
- **Interim external services (free, no card; backup until native modules land):**
  Instatus status page live (`syncbay.instatus.com`), Sentry SDK merged
  (PR #69) with DSN wired into Vercel Production+Preview and redeployed
  (test-error ingestion still to confirm — no example route deployed),
  PostHog/Upstash/Axiom/Inngest accounts created; Umami is
  assigned to **AegisPay**, not Syncbay. Better Stack signup was blocked
  ("temporarily unavailable"); Oracle Cloud is skipped (requires a card).
- **AWS free-tier guardrails deployed (2026-12-27, PRs #76/#78):**
  `SyncbayFreeGuardrails` stack CREATE_COMPLETE in account …6948 (us-east-1):
  Budgets $1/$5/$20, anomaly subscription reusing the existing
  `Default-Services-Monitor` (PR #78), CloudTrail + private audit S3,
  Access Analyzer, DynamoDB `syncbay-cache` (5/5, TTL), 3 CloudWatch alarms
  + dashboard, SNS topic with admin@syncbay.app confirmed. Root MFA is now
  an authenticator app registered 2026-12-27. Detail:
  [`docs/operations/aws-free-tier-audit.md`](./docs/operations/aws-free-tier-audit.md).
  `SyncbayFreeTier` remains undeployed — reconcile/import first, never `cdk deploy --all`.
- **Superseded:** AWS Amplify control plane, Aurora, ElastiCache, ECS/NLB/Global
  Accelerator runner fleet and Cloudflare DNS (Dec 14–18 era) are history, not
  current architecture. Their docs are kept as migration history and marked so.

## Modules

| Module | Today | Next |
|---|---|---|
| Deploy core | GitHub push/PR previews, Docker/Nixpacks/native builds, zero-downtime, rollback, stack templates | Build speed, sandbox builds, multi-runner placement |
| Runner fabric | Webhook driver, signed requests, health monitor + auto-heal, managed Postgres/Redis/MySQL, volumes, web terminal | Queue/pull HA, runner fleet + capacity reporting, SSH build |
| Domains/edge | Wildcard + custom domains, proxy routing, WAF, canary | Custom-domain TLS without Cloudflare SaaS, tunnel connector |
| Billing | Polar credits + plan subscriptions (monthly/annual, portal, staff billing, dunning; sandbox proven), usage metering, spending caps, invoices | Live Polar (approval), PKR/local payments |
| Staff/ops | Staff console, audit, moderation, abuse reports | Staff passkeys, abuse signals, CSV exports, margin registry |
| **Native services** | Interim external accounts (above); building blocks in repo (analytics, telemetry, cache, jobs, health, `/status`, flags) | Phases N0–N7 below |
| Templates | Stack templates + template manifest in wizard | One public starter repo per landing template, deploy buttons |
| Data | Query Studio (read-only role), Data view, R2 backups, runner-mediated backup restore (empty target, Owner/Admin) | Volume snapshots/enforcement, PITR |

## Phases

### Phase A — Trust and activation (now)
- [x] Live Polar production configured (org/products/webhook/`POLAR_ENV=production`, 2026-12-28)
- [ ] Live Polar purchase + refund proof (skipped by founder 2026-12-28; credit/refund clawback remains unverified live)
- [x] Sentry SDK merged as interim error tracking (PR #69; DSN wired in Vercel, redeployed)
- [x] Guarded Sentry test trigger added (`POST /api/internal/sentry-test`: CRON_SECRET bearer or SUPER_ADMIN session, returns event id, PII-scrubbed) + super-admin **Send Sentry test event** button (staff console Overview → Diagnostics, same-origin POST, shows event id)
- [x] Sentry scrub hardened: `Forwarded`/`X-Forwarded-*`/`X-Real-IP`/`X-Vercel-Proxied-For` client-IP headers, `X-Vercel-Ip-*` geo headers, and `ip`/`geo`/`server_name`/`hostname` fields dropped before send (covered by `test:sentry`)
- [x] Sentry test-error ingestion confirmed in Sentry UI (event scrubbed: no client IP, `Forwarded`, or `server_name`; Sentry Prevent-Storing-IP + `user.geo` scrub rule enabled — residual geo is Vercel function-region enrichment, not end-user)
- [x] Vercel production `patchFetch is not a function` build failure fixed (PR #92: production builds use no restored webpack filesystem cache, `scripts/vercel-build.mjs` clears restored cache, Sentry webpack auto-instrumentation off; `Sentry.init` + scrub + `onRequestError` capture unchanged) — main Actions + Vercel production green, live build verified
- [x] Sentry flush hardened (retrying `flushSentry`, test trigger returns 502 instead of claiming success when unflushed, `onRequestError` flushes in Next `after()` so serverless freeze cannot drop queued events)
- [x] Cloudflare-front copy corrected: Vercel DNS/edge proxy is the request path; Cloudflare = R2/tunnel only where configured. `VAR_ENCRYPTION_KEY` set in Vercel Production+Preview
- [ ] Verify Instatus health monitor path; decide `status.syncbay.app` custom domain (options + exact monitor target in docs/operations/status-and-sentry-phase-a.md; /status and /api/status now link `syncbay.instatus.com`)
- [ ] Re-check Vercel Function Storage after retention cleanup; escalate if still ~7.4 GB
- [ ] Tighten RDS security group (remove broad 5432 ingress where possible)
- [ ] Security cleanup: rotate exposed credentials, GitHub Actions → OIDC, remove legacy secrets after test
- [x] Migration importer parsers (Railway/Render/Heroku/Compose/env export, redacted preview plan, `test:migration`) + authenticated preview API (`POST /api/v1/migration/preview`, env values always redacted, creates nothing)
- [ ] Migration importer apply/execution (create services/databases/env from a previewed plan; needs its own design + UI), pricing calculator audit
- [x] No dead "Coming soon" plan action: usage page joins a stored plan waitlist (`POST /api/v1/leads`) when a Polar product is unconfigured; enterprise form is a stored lead (same API, staff-notified when Resend is configured) instead of mailto-only. Interim storage reuses `abuse_reports` (OTHER/priority 3, `[LEAD:…]` prefix) — dedicated Lead model + staff inbox is the follow-up
- [x] Marketing analytics stance: honest no-tracking (no third-party analytics/ad scripts on public pages, strictly-necessary cookies only, therefore no consent banner; see `src/lib/analytics/privacy.ts` and /privacy). Any future non-essential tracking needs opt-in consent first; cookieless customer pageviews are N2 below
- [ ] Template gallery with live demos (MSNS, Executive Mochi, school/clinic/agency/SaaS starters)

### Phase B — Native services foundation (N0)
Detail: [`docs/strategy/native-services.md`](./docs/strategy/native-services.md) §3.
- [ ] N0.1 Tenant keys + ingest gateway + quota/hard cap (`ServiceKey`, `/api/ingest/*`, scrub, visible pause — never silent-drop)
- [ ] N0.2 Event store + hourly/daily rollups + retention sweep (Postgres partitioned; ClickHouse only when volume proves it)

### Phase C — Native Status + Errors (N1)
- [ ] N1.1 Status: components = real topology, monitors/heartbeats, incidents, subscribers, static status export independent of control plane
- [ ] N1.2 Errors: `@syncbay/errors` SDK, explainable fingerprint grouping, issue lifecycle, regression/spike alerts
- [ ] N1.3 Source-map debug-ID upload in build, symbolication, release health, rollback from issue

### Phase D — Native Pulse Analytics (N2)
- [ ] N2.1 Tracker (<5 KB, first-party, cookieless), pageviews/sessions/realtime, env-separated, deployment markers
- [ ] N2.2 Custom events, goals, funnels, retention; properties/identified users **not metered** (size/cardinality caps instead)

### Phase E — Native Logs + Cache (N3–N4)
- [ ] N3 Unified build/runtime/edge log search + live tail + threshold monitors; Parquet export (no query-language lock-in)
- [ ] N4 Redis REST gateway + read-only tokens + `@syncbay/ratelimit` over managed Redis; honest REST-gap docs

### Phase F — Native Workflows (N5)
- [ ] N5.1 Durable functions MVP: event/cron/webhook triggers, step checkpoints, sleep/wait-for-event, per-step retry, run traces, keyed concurrency
- [ ] N5.2 Local dev server, replay, starter templates

### Phase G — Unify + monetise (N6)
- [ ] N6.1 Unified Services dashboard, cross-links (error↔log↔deploy↔run↔incident), Polar-credit metering, estimator, 50/80/100% cap alerts, unlimited seats
- [ ] N6.2 Compare pages vs Umami/PostHog/Upstash/Axiom/Inngest/Sentry/Instatus/Better Stack (scannable, no cheapest claim without evidence)

### Phase H — Platform depth (parallel track)
- [ ] Multi-runner queue/pull HA, placement + capacity reporting, runner regions
- [ ] Sandbox builds (rootless Docker/socket proxy), Docker Hub pull-through mirror
- [ ] Volume size enforcement + snapshots; database PITR
- [ ] MySQL provisioning/Query Studio verified on a real server; Query Studio tunnel via runner
- [ ] Staff passkeys, automatic abuse signals, dunning/refunds, CSV exports
- [ ] AWS free-tier CDK stack reconcile/deploy (S3/SQS/ECR/Lambda/EventBridge/OIDC) — approval first, no paid resources
- [ ] PKR pricing + local payment pilot; agency mode (client workspaces, transfer, white-label)

### Phase I — Scale (only when volume/revenue proves it) (N7)
- [ ] ClickHouse raw-event store, multi-region probes (≥3-location confirmation), sampled masked session replay, flags/experiments on existing `FeatureFlag`
- [ ] Paid runner expansion, SSO/RBAC/audit tiers, SLA — each with unit-economics approval

## Completed (condensed history)

- **Core (M1–M8, v1.0–v1.5):** deploy loop, runner drivers/daemon, PR previews,
  edge registry + `proxy.ts`, managed Postgres/Redis, web terminal, durable
  deploys, persistent logs/metrics/usage, spending caps, scale-to-zero, WAF,
  canary, Query Studio, health monitor + auto-heal, stack templates (11 stacks
  verified), Data view, staff console + audit + moderation, env encryption at
  rest (AES-256-GCM), per-service Docker networks, R2 database backups.
- **Dec 14–18 (superseded infra):** Amplify/Aurora/ElastiCache/ECS/NLB/Global
  Accelerator era; code from it (CDK, runner HA plan) is retained, the
  infrastructure is not current. See `docs/operations/aws-migration.md` (history).
- **Dec 25–27:** Vercel control-plane cutover (PR #35), RDS database, EC2 runner,
  wildcard DNS on Vercel, GitHub/Google OAuth, Polar sandbox billing + invoices
  (PRs #58–#60), competitor/compare pages (#41/#49/#67), dashboard UX (#56),
  build-speed work (#45/#48), customer proxy/CSP fixes (#51–#55), UI audit +
  Tailwind fix (#68), free-tool setup (Instatus live, Sentry/PostHog/Upstash/
  Axiom/Inngest accounts, Umami→AegisPay), native-services plan adopted
  (#70), PRD v1.6 + README (#71), Dependabot glob fix (#73), AWS free-tier
  audit + guardrails deployed (#76, anomaly-monitor reuse #78), runner
  container hardening (#77), Sentry DSN wired + redeployed, root MFA
  authenticator registered, Polar-only/RDS/EC2 copy sweep (#82), Cloudflare-front
  copy correction + guarded Sentry test trigger (this PR).

## Tech debt
- [ ] OAuth `Account.access_token`/`refresh_token` are stored plaintext (env vars + DB connection URLs are AES-256-GCM encrypted, legacy plaintext read via `maybeDecrypt`); encrypt on write + backfill existing rows, updating every reader (`src/lib/github.ts`, `src/server/routers/github.ts`, auth upsert) in one slice
- [ ] Volume `sizeGb` is recorded, not enforced, and there are no volume snapshots (docs state this honestly); enforcement/snapshots are runner work (Phase H)
- [ ] Terms still say "one-click restore is not currently available" although runner-mediated backup restore shipped — copy sweep owed
- [ ] React Compiler advisories (`react-hooks/set-state-in-effect`, `preserve-manual-memoization`) downgraded to warnings in `eslint.config.mjs`
- [ ] Remaining lint warnings (mostly `no-explicit-any`, unused vars)
- [x] Stripe code removed (card UI, payment engine, webhooks); Polar plan UI/staff/dunning shipped (PRs #99-#101); live Polar still founder-gated
