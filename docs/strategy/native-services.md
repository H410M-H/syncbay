# Syncbay-native services — research + design + PR roadmap

Prepared 2026-12-27 at H470H's direction: *"Check how their services and how they model and serve it. Then build better versions for Syncbay as native services."*
Vendors researched: Umami, PostHog, Upstash, Axiom, Inngest, Sentry, Instatus, Better Stack. Prices checked Dec 2026 against vendor pages (sources inline). **Plan adopted 2026-12-27 — implementation is one PR per item in §3, merge approval per PR.** External accounts already created (Instatus live at syncbay.instatus.com, Sentry project `syncbay` with SDK PR in flight, PostHog/Upstash/Axiom/Inngest free accounts created 2026-12-27, Umami assigned to AegisPay not Syncbay, Better Stack signup blocked, Oracle skipped for card requirement) are interim/backup, not the long-term product. Adopted into [`ROADMAP.md`](../../ROADMAP.md) Phases B–G/I (N0–N7) on 2026-12-27; each module replaces its vendor only after passing its acceptance tests.

## 1. What each vendor actually sells (model, price, architecture)

### Analytics — Umami vs PostHog
- **Umami**: privacy-first, cookieless web/product analytics; MIT self-host or Cloud. Hobby $0: 100k events/mo, 1 site, 6-mo retention, collection pauses at cap. Pro $20/mo: 1M events, 20 sites/10 members, 2-yr retention, $0.00003/event overage. Business $200/mo: 10M events, replay/heatmaps (5k replays incl.). Trap: **each stored event property/session item also counts as an event**. Arch: ~2–4KB tracker → `/api/send` (+`/api/batch`) → Next.js/Node + PostgreSQL; anonymous sessions derived server-side, optional distinct IDs. Simple, Postgres scaling ceiling. https://umami.is/pricing
- **PostHog**: developer product platform (analytics + replay, flags, experiments, surveys, errors, warehouse, logs). $0 base, per-product free allowances shared org-wide: **1M analytics events, 5k web recordings, 1M flag requests, 100k exceptions, 10GB logs**; 1 project, 1-yr retention, unlimited seats; overflow **dropped**. PAYG: anonymous event $0.00005, **identified add-on +$0.000198/event**, replay $0.005, flags $0.0001/req, errors $0.00037. Boost $250/mo / Scale $750/mo for SSO/RBAC/HIPAA. Arch: SDKs (autocapture) → Rust capture → Kafka → workers → **ClickHouse** events, Postgres metadata, Redis, object storage for replay. Self-host officially unsupported/hobby. https://posthog.com/pricing.md
- **Lesson**: Umami = MVP scope/simplicity model; PostHog = identity + metering + expansion model. Don't clone PostHog's suite first. Avoid property-counting and identified-event surprise; autocapture off/allowlist by default.

### Redis/cache — Upstash
- Serverless data platform (Redis, Vector, Search, QStash, Workflow, Blob), per-request pricing. Redis Free $0 no card: 1 DB, 250MB, **500k commands/mo**, 10GB bandwidth. PAYG **$0.20/100k commands** + $0.25/GB-mo storage per replica; fixed $10 (250MB)→$1,500 (500GB)/mo unlimited commands within throughput cap; **Prod Pack +$200/mo/DB** for HA/SLA/encryption-at-rest/SOC2. Adding a card **removes free allowance**; replicated writes re-billed; Lua bills per inner call.
- Arch wedge: **dual interface — RESP/TCP + HTTPS REST** (Bearer + read-only token, pipeline/multi-exec), so it works from edge/serverless/browser with no connection pools. Persistence always on (memory + block storage), global read replicas (~14 AWS + 4 GCP), eventual consistency. SDKs `@upstash/redis`, `@upstash/ratelimit` are half the product.
- Weaknesses: REST 5–15ms vs <1ms TCP; no blocking commands/Pub-Sub/WATCH over REST; per-command billing punishes polling workers; HA/encryption gated behind $200. https://upstash.com/docs/redis/overall/billing

### Logs — Axiom
- Managed machine-data store (logs/traces/metrics/events), schema-less datasets, APL (KQL-style pipe) query. Personal $0: **500GB/mo loading, 25GB storage, 30-day retention, 1 user, 3 datasets, 3 monitors** — but only 10GB-hours query compute (≈25GB actually searched). Cloud $25/mo + usage with 1TB loading allowance; meters: loading $0.12→$0.06/GB, query $0.20→$0.08/GB-hour, storage $0.03/GB-mo decaying with age. SSO/RBAC/audit add-ons $50–100/mo each.
- Arch: regional HTTPS edge ingest (JSON/NDJSON/OTLP, Vercel/Cloudflare drains) → WAL → **columnar compressed blocks (25–50×) on S3** → ephemeral serverless query workers, predicate pushdown. Compute/storage separation = generous free ingest.
- Weaknesses: APL lock-in (not SQL), cloud-only, three-meter bill opacity, thin prebuilt dashboards, free tier seat/dataset gates. https://axiom.co/pricing https://axiom.co/docs/platform-overview/architecture

### Durable jobs — Inngest
- Durable-execution **control plane**, not compute host: functions live in your app, split into checkpointed steps; Inngest schedules, retries only failed step, resumes after sleep/wait-for-event. Invoke via signed HTTP Serve endpoint (`/api/inngest`) or outbound-WebSocket Connect worker. Free $0: **50k executions/mo, 5 concurrent steps, 500k events, 24h trace history**, pauses at quota. Pro from $99/mo (1M executions), Business $499/mo. **1 execution = 1 run + each step** (5-step run = 6) — headline trap.
- Arch: Event API → Runner (match/resume waits) → multi-tenant queue (fairness/flow control) → Executor → state store (step outputs/errors); self-host = embedded Redis/SQLite or external Redis/Postgres/K8s. Replay semantics: handler reruns, completed steps memoised — side effects must be in steps + idempotent.
- Copy: staged flow control (rate-limit/batch → debounce/singleton → keyed concurrency/throttle/priority), run traces, replay, local dev server. Weaknesses: $0→$99 cliff, step billing, determinism discipline, SSPL licence. https://www.inngest.com/pricing

### Errors — Sentry
- Code-centric observability: SDK → project DSN → grouped **issues** (fingerprint: explicit → in-app stack frames → exception → message), breadcrumbs, release health/regressions, suspect commits, alerts; traces/logs/replay/profiling/Seer AI layered on. Developer free: **1 user, 5k errors/mo, 5M spans, 50 replays, 30-day lookback**, no extra volume purchasable. Team $26/mo annual (50k errors, unlimited users), Business $80/mo annual — **buys controls (SSO/RBAC/HIPAA), not more volume**. Overage ~$0.000363/error; quota exhausted = data dropped.
- Arch: SDK → **Relay** (Rust: DSN/quota/PII scrub) → Kafka → Symbolicator (source maps by debug ID) → nodestore/object storage + **ClickHouse via Snuba**; Postgres orgs/issues/rules, Redis quotas. Self-host heavy (4CPU/16GB+16GB swap min, Relay/Kafka/Snuba/ClickHouse…), FSL licence.
- Lesson: **grouping quality is the product**; automatic debug-ID source-map upload in build pipeline; many-meter bills + silent drops are the anti-pattern. https://sentry.io/pricing/ https://develop.sentry.dev/self-hosted/data-flow/

### Status/uptime — Instatus vs Better Stack
- **Instatus** (status-page-first): Starter $0: 15 monitors @2-min, 1 public page, 200 subscribers, 5 team. Pro $15/mo annual: 50 monitors @30-sec, custom domain, 5k subscribers (private page +$22.50). **Business $225/mo annual** (1,000 monitors, phone alerts, SAML) — 15× cliff. Flat per page, not per seat. Arch: **Jamstack static page on CDN, regenerated on update** — stays up during your outage. SMS = BYO Twilio. https://instatus.com/pricing
- **Better Stack** (observability/incident-first): Free: 10 monitors + 10 heartbeats @3-min, 1 page **with custom domain**, ~1k subscribers, Slack/email only. Responder licence **$29/mo/person** (unlimited phone/SMS, 30-sec checks); +50 monitors $21/mo; status add-ons brutal: password $42/page/mo, **white-label/SSO/IP-allowlist $208/page/mo each**. Arch: multi-region probes, **incident only after failure verified from ≥3 locations**, failure evidence (screenshot/traceroute/timeline), Playwright transaction checks, heartbeats.
- Shared model: components/groups, 90-day bars, incident lifecycle Investigating→Identified→Monitoring→Resolved, maintenance windows, per-component subscribers. https://instatus.com/pricing (Better Stack figures via Dec 2026 pricing reads)

## 2. The better Syncbay-native design

**One plane, not eight clones.** Every vendor above re-sells the same primitives: ingestion endpoint + keys, queue, tenant-scoped storage, rollups, alerts, dashboard, metering. Syncbay already owns the context none of them have: **workspace → project → service → deployment/release → runner**. Native services are differentiated by that context, first-party collection, and one bill in Polar credits.

### Product shape (modules on one pipeline)
| Module | Replaces | Syncbay-native twist |
|---|---|---|
| **Pulse Analytics** | Umami/PostHog | Auto-installed per service, env-separated (prod/preview), deployment markers + release comparison, first-party domain collection (ad-block resistant), cookieless default |
| **Errors** | Sentry | Source maps uploaded automatically by Syncbay build (debug ID), issue ↔ deployment/suspect-commit native, one-click rollback from issue |
| **Logs** | Axiom | Build + runtime + edge logs already in Syncbay, unified search, SQL/structured filters (no APL lock-in), Parquet export to user's bucket |
| **Cache (Redis)** | Upstash | Managed Redis already provisioned on runner; add REST gateway + ratelimit SDK; TCP inside Syncbay network = <1ms, no per-command surprise for polling |
| **Workflows** | Inngest | Extend existing DeploymentJob/CronJob into general durable functions; steps run on user's own Syncbay service/runner (BYO compute), cron + events + webhooks |
| **Status** | Instatus/Better Stack | Components = real Syncbay topology + per-tenant app status; heartbeats from runners/crons native; incident shows "what shipped just before" |

Feature flags already exist (`FeatureFlag` model) — fold into Pulse later; don't rebuild.

### What Syncbay already has to build on (repo-verified)
`TrafficSample` + `src/lib/analytics/`, telemetry `log-store/event-bus/redact/metrics-sampler`, OTel instrumentation, `src/lib/cache/redis.ts` (ioredis + Upstash REST fallback in edge registry), managed Postgres/Redis containers with `REDIS_URL` injection, `DeploymentJob` + `CronJob/CronRun` + orchestrator job-queue, health monitor (1-min probes, auto-heal, error-rate alerts), public `/status` + `statusRouter`, `UsageRecord` metering, Polar credits, WAF in `proxy.ts`, staff console/audit. Native services = productising these, not greenfield.

### Shared architecture
```
SDKs (browser <5KB / Node / OTLP / REST) ──► Ingest gateway (Vercel control plane)
  public project key + domain allowlist │ secret server key │ DSN-style per-service key
  validation, bot filter, PII/secret scrub (reuse telemetry/redact), quota + spike cap, idempotency
        │
        ▼  queue (Postgres SKIP LOCKED first; SQS free-tier when volume proves it)
Workers (cron/after() now, runner later): normalise, sessionise, fingerprint/group,
  identity resolve, rollups (hourly/daily), alert evaluation, retention sweep
        │
        ├─ Postgres (RDS): tenants, projects, issues, incidents, monitors, rollups,
        │    raw events time-partitioned (phase 1)
        ├─ Object storage (R2/S3): event payloads, source maps, replay blobs, log blocks/Parquet
        ├─ Redis (runner): rate limits, quotas, realtime counters, cache module itself
        └─ Phase 2 only if volume proves it: ClickHouse for raw events/spans/logs
Status page: static HTML/JSON regenerated on incident update, served from infra
  independent of control plane (separate Vercel project / R2+CDN) — Instatus lesson.
```
Rules: every row scoped workspace/project/service/env; hard spending cap default ON with 50/80/100% warnings; **never silent-drop** — paused/dropped state visible in dashboard + email; unlimited seats (charge usage/retention, not collaboration); custom domain + private status page + no vendor footer included (it's our platform); export + delete per tenant (GDPR-style) from day one.

### Pricing design (Polar credits, PKR-friendly)
Free per **workspace** (not per project — anti-abuse), generous but bounded; overage in credits with estimator; no cliffs, no $208 add-ons, no per-seat.
- **Free**: 100k analytics events, 5k errors, 1GB logs (7-day), 10 monitors @2-min + 1 status page (custom domain), 250MB Redis/500k REST commands, 25k workflow executions (run+steps shown explicitly), 200 status subscribers.
- **PAYG overage** (credits): events $0.03/1k, errors $0.30/1k, logs $0.10/GB ingest, monitors $0.20/monitor/mo @30-sec, Redis fixed tiers $5/250MB→, workflow $0.50/10k executions. Identified users, properties, seats: **not metered** (caps on size/cardinality instead) — explicit anti-Umami/PostHog positioning.
- Retention/SSO/audit = plan features later; SMS/phone alerts pass-through at cost or fair bundled allowance.

### Risks / constraints
Runner is one t3.micro (5–15 tiny apps) — native services must not eat tenant capacity: control-plane ingest + Postgres rollups first, heavy query/replay deferred; ClickHouse only with a second runner. Ingestion abuse/cardinality bombs need quotas before public launch. PII scrubbing is core (esp. AegisPay: Umami stays AegisPay's, no payment data in any native analytics/log). Free Vercel/AWS only until revenue; RDS storage is the first real cost driver — retention defaults tight.

## 3. PR roadmap (each = one PR, merge approval per PR, tests required)

**Phase 0 — Foundation**
1. `feat(services): tenant keys + ingest gateway + quota/cap` — `ServiceKey` model (public/secret/DSN), `/api/ingest/*` validation/scrub/rate-limit, usage counters → `UsageRecord`. Tests: auth, allowlist, quota pause visible. (M)
2. `feat(services): event store + rollups + retention sweep` — partitioned `AnalyticsEvent/ErrorEvent/LogEvent` (or unified `TelemetryEvent`), hourly/daily rollup tables, cron retention. (M)

**Phase 1 — Status + Errors (fastest visible win; replaces Instatus/Sentry dependence)**
3. `feat(status): components, monitors, heartbeats, incidents` — extend health monitor + `/status`; HTTP/keyword/TCP/SSL-expiry checks, confirmation window, maintenance, incident lifecycle, subscribers (email/RSS/webhook), static status export + `/status.json`. (L)
4. `feat(errors): SDK + grouping + issues UI` — `@syncbay/errors` browser/Node capture, fingerprint v1 (stack frames→exception→message, versioned + explainable), issue lifecycle/assignment, alerts on new/regression/spike. (L)
5. `feat(build): source-map debug-ID upload + release health` — build pipeline injects debug ID, uploads maps privately to R2, symbolication in issue view, regression vs previous release, rollback link. (M)

**Phase 2 — Pulse Analytics**
6. `feat(pulse): tracker + pageviews/sessions/realtime` — <5KB script, first-party endpoint, cookieless sessions, referrer/UTM/geo/device, realtime. Auto-enable toggle per service + env injection. (M)
7. `feat(pulse): custom events, goals, funnels, retention` — typed size-capped properties, optional identify/group, deployment markers on charts. (M)

**Phase 3 — Logs**
8. `feat(logs): unified log search + live tail + monitors` — build/runtime/edge into one dataset per service, structured filters + SQL-ish query, saved views, threshold monitors → alerts; Parquet export to bucket. (L)

**Phase 4 — Cache**
9. `feat(cache): Redis REST gateway + ratelimit SDK` — REST command/pipeline/multi-exec over managed Redis, read-only tokens, `@syncbay/ratelimit`, budget cap, usage in dashboard. Document REST gaps honestly. (M)

**Phase 5 — Workflows**
10. `feat(workflows): durable functions MVP` — generalise DeploymentJob: event/cron/webhook triggers, step checkpoints, sleep/wait-for-event, per-step retry, signed Serve endpoint + Connect worker, run trace UI, staged flow control (keyed concurrency first). (L)
11. `feat(workflows): local dev + replay + templates` — dev server, rerun/replay, starter templates (webhook processing, nightly jobs, AI pipeline). (M)

**Phase 6 — Unify + monetise**
12. `feat(services): unified dashboard + credits metering + caps UI` — one Services tab per project, cross-links (error↔log↔deploy↔workflow run↔incident), Polar credit deduction, estimator, 50/80/100% alerts. (M)
13. `docs(compare): native services vs Umami/PostHog/Upstash/Axiom/Inngest/Sentry/Instatus/BetterStack` — scannable compare pages, no cheapest claim without evidence. (S)

**Phase 7 — Scale (only when volume proves it)**
14. ClickHouse raw-event store, multi-region probes (≥3-location confirmation), session replay (sampled, masked), flags/experiments on existing `FeatureFlag`.

Sequencing logic: foundation → status/errors (trust + daily use, replaces two live vendors) → analytics (activation funnel) → logs/cache/workflows (platform depth) → monetisation once usage is real. Interim external accounts stay as backup/comparison until each native module passes its acceptance tests; Sentry SDK PR already in flight can land as interim and be swapped behind the same DSN-style interface later.
