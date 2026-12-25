# Syncbay Roadmap

## Completed
- [x] **M1–M6** Core platform, which includes:
  - PR preview pipeline
  - runner drivers (Webhook / Queue / SSH / Local)
  - runner daemon and port allocator
  - tunnel ingress generator
  - edge registry and middleware
  - Knip customer-repo analyzer
  - cold-start splash
  - E2E suites
- [x] **M7** Deployment logs sync, auto-deploy webhook, dashboard UX
- [x] **M8** Global Edge Tunnel & Custom Domain Ingress, plus the HTTP 530 resilient local fallback
- [x] Google sign-in and generated-hostname resolution (PR #10)
- [x] **v1.0 Baseline**, which includes:
  - repository-level `knip` gate (`knip.json`)
  - runner `build` script with `.ts`-extension ESM imports
  - lint baseline at 0 errors
  - dead-code purge
  - invitation emails wired to Resend
  - Syncbay-only branding
  - rewritten CLAUDE.md / README.md

## Completed — v1.0 Sprint
- [x] **Persistent edge registry.** Two-tier registry: an L1 TTL Map plus an L2 Upstash REST store, falling back to the DB. Migrate `middleware.ts` → `proxy.ts`. Fix preview auto-refresh on the BUILDING/SLEEPING → ACTIVE transition.
- [x] **Runner and tunnel fabric.** Signed requests with fresh timestamps, exponential backoff, logs published to `logEventBus`, and exit codes surfaced. Use the mock executor only in serverless environments. Generate cloudflared YAML/JSON ingress with a reload hook.
- [x] **Managed databases and terminal.** Postgres and Redis containers on the runner, health checks, `DATABASE_URL`/`REDIS_URL` auto-injection, and an SSE/POST web terminal with a simulated fallback.
- [x] **CI/CD and environment validation.** GitHub Actions CI, OAuth callback hardening for Vercel previews, a React Email build check, and a complete `.env.example`.

## Completed — v1.1 (backend de-mocked)
- [x] Stateless web terminal: signed session tokens, `TerminalSession` rows; works across Vercel instances
- [x] `requestTunnelReload()` rebuilds cloudflared ingress from the DB after every deploy, stop, sleep, domain change
- [x] Single-use nonces on every signed runner request (GET replay closed)
- [x] Session cookie scoped to `.syncbay.app` (`AUTH_COOKIE_DOMAIN`) so the wake button works on service hosts
- [x] `PROJECT.md` rewritten to the current architecture
- [x] Real `/health` probing on Vercel; durable deploys (`DeploymentJob` + `after()` + cron recovery); pull-mode runners
- [x] Supersede/stop on redeploy; real pause, delete, restart, rollback; PR commit status success/failure
- [x] Persistent deployment logs, real runner metrics, hourly usage metering, spending caps, scale-to-zero crons
- [x] Real DNS domain verification; Cloudflare calls fail closed in production; real cache purge
- [x] Stripe SetupIntents/PaymentIntents/invoices/webhooks (no card data on Syncbay); real R2 buckets
- [x] DB-backed cron jobs, WAF (enforced in `proxy.ts`), canary routing; real Query Studio (read-only by default)
- [x] Runner-native Postgres/Redis provisioning without Docker; volume mounts

## Completed — v1.2 (operations)
- [x] Runner configuration preflight with actionable errors; project actions (redeploy/pause/resume/rename/delete)
- [x] Live dashboard analytics and per-deployment traffic counters (`TrafficSample`); canary rollback uses real 5xx data
- [x] Runner image ships `docker buildx` and repairs a missing plugin itself; secrets redacted from logs

## Completed — v1.3 (availability and build reliability)
- [x] **Always-on by default.** `scaleToZero` defaults to off; the every-minute cron starts a sleeping always-on service again (`src/lib/scale/always-on.ts`)
- [x] **One owner per hostname.** A service routes only its own `Domain` rows; a second service with the same name and environment gets a suffixed host (`src/lib/domains/`)
- [x] **Zero-downtime deploys.** The live version keeps its route while a new one builds and after a failed release (engine, DB resolver)
- [x] **App port vs host port.** `Service.port` is the app's port; `Deployment.assignedPort` is the runner's host port and drives routing and tunnel ingress
- [x] **Runner start-up checks.** 120 s health window, crash detection with the container's output, detection of the port an app really listens on, hint for apps bound to 127.0.0.1
- [x] **Readable build failures.** Errors carry the end of the build output; Node 22 for unpinned Nixpacks projects; at most 2 builds at once
- [x] **Secrets stay out of commands.** Environment values travel in the CLI's process environment, never on a command line or in a log; git never sees service variables
- [x] **Private database networking.** Apps reach a database on the same runner through the Docker bridge; the registry of databases survives a runner restart; optional `RUNNER_DB_PORT_RANGE`
- [x] Repository cleanup: stale planning files, generated graph output and a committed tunnel script removed

## Completed — v1.4 (staff console and security)
- [x] Syncbay session cookies are stripped from traffic forwarded to customer apps (edge and runner); workspace endpoints no longer return password hashes
- [x] Staff console `/admin`: roles (super admin, admin, support, moderator, billing, viewer), reason-gated actions, append-only staff audit, `SUPER_ADMIN_EMAILS` bootstrap
- [x] Customer 360 (search by email/slug/host/Stripe id, notes, lifecycle, tags), workspace and user suspension, service take-down, public abuse reports and moderation queue
- [x] Unattended deploys use a working GitHub token of the project's workspace; log streams end before the 300 s function limit and resume
- [x] pgAdmin over an SSH tunnel documented in the Databases page

## Completed — v1.5 (keep apps up, build any stack)
- [x] Health monitor: live apps probed every minute; restarted (or redeployed) after two failed probes, with cooldown and audit
- [x] Runner auto-updater on the server (pull + rebuild when runner code changes, retries, status on `/health` and the dashboard)
- [x] Visitors see a self-refreshing "restarting" page instead of a CDN 502 while an app is down
- [x] Syncbay stack templates: generated Dockerfiles for Node/Next.js, Angular/React/Vue/static SPAs, Python (Flask, FastAPI, Django), Go, Rust, PHP/Laravel, Java, Ruby, Deno, Bun; 11 stacks verified end to end
- [x] Data view per project: test connections and browse databases (read-only previews), buckets (folders, downloads) and volumes (files)
- [x] Security review fixes: repository symlinks never followed by the runner, runner secrets never passed to apps, `rootDir` confined, Query Studio read mode hardened, viewer access narrowed

## Completed — AWS migration (2026-12-14)
- [x] Control plane migrated from Vercel to AWS Amplify Gen3 (OpenNext adapter, us-east-1)
- [x] Database migrated from Neon to Aurora Serverless v2 (aurora-postgresql 16.8, 17 migrations applied)
- [x] Upstash Redis removed; AWS ElastiCache Serverless provisioned (VPC-only; code falls back gracefully)
- [x] Cron jobs migrated from Vercel cron to EventBridge Scheduler → Lambda `syncbay-cron`
- [x] `prisma migrate deploy` runs automatically on every Amplify build (via `amplify.jsonc`)
- [x] Custom domain `syncbay.app` configured in Amplify Gen3 with ACM certificate

## Completed — v1.5 observability (2026-12-15)
- [x] **v1.5 observability**: CloudWatch Omni Space (ap-southeast-2), ADOT Lambda tracing, Next.js OTel instrumentation, Omni dashboard + alerts, log retention policies, budget alerting

## Completed — v1.7 (security + data safety) — 2026-12-16
- [x] **Persist runner launch specs**: LaunchSpec saved to `${RUNNER_STATE_DIR}/launch-specs/<id>.json` on creation; loaded on daemon startup (`adoptRunningContainers`); deleted on stop — restart/rollback work after runner restarts
- [x] **Encrypt env vars at rest**: AES-256-GCM via `src/lib/crypto/env-encryption.ts`; writes in service router, template provisioner, database provider all call `encrypt()`; resolver decrypts with `maybeDecrypt()` — legacy plaintext rows pass through unchanged. Set `VAR_ENCRYPTION_KEY=<64-hex>` and run `scripts/encrypt-existing-vars.ts` to migrate existing rows.
- [x] **Per-service Docker networks**: each service gets `syncbay-svc-<serviceId>` bridge network; app container and managed DBs both join it; prevents cross-tenant container reach
- [x] **Database backups to R2**: `src/lib/database/backup.ts` + runner `POST /api/databases/:id/backup` runs `pg_dump | gzip | curl PUT presigned`; `DatabaseBackup` table (migration `20261216000002`); weekly sweep cron on Sundays. Set `R2_BACKUP_BUCKET`, `R2_ENDPOINT`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`.

## Completed — v1.6 (runner HA + ops hardening) — 2026-12-16
- [x] **Runner SSL cert fix**: runner self-signed cert trusted in Lambda via `RUNNER_CA_CERT` env var + `NODE_EXTRA_CA_CERTS` set in `instrumentation.ts` on cold start
- [x] **Runner hot standby (runner 2)**: second EC2 t3.large (`i-0826c9f578ab64bd1`, us-east-1b, 44.211.159.178) provisioned with identical setup; HA plan at `docs/operations/runner-ha-plan.md`
- [x] **Health monitor email alerts**: workspace owners/admins receive email on auto-heal; service deployment marked `CRASHED` when restart throws
- [x] **Show builder + detected stack**: `Build.builder` and `Build.detectedStack` fields added (migration `20261216000001`); runner surfaces them from `PipelineResult`; deployment detail page shows them in the Details panel
- [x] **Monthly invoicing catch-up**: `runMonthlyInvoicingIfDue` now runs on days 1–7 (from 02:00 UTC) so the previous month's invoices are created even if the cron was down on the 1st

## Completed — v2.0 (NLB + Global Accelerator live) — 2026-12-16
- [x] **SCP updated** (`p-vrf5ypw2`): added `elasticloadbalancing:*` to UsEast1Partitional, `globalaccelerator:*` to UsWest2Partitional, `ssm:*` to UsEast1Partitional
- [x] **NLB created** (`syncbay-runner-nlb`, `syncbay-runner-nlb-833959a41e51c18b.elb.us-east-1.amazonaws.com`): TCP:8080, both ECS runner instances registered as targets, health checks on `/health`
- [x] **Global Accelerator live** (`syncbay-runner`, `aa16018ad7dc5f486.awsglobalaccelerator.com`): static IPs `75.2.66.184` + `166.117.229.252`, TCP:443 + TCP:8080, endpoint → NLB us-east-1
- [x] **CDK stack fixed**: `fromVpcAttributes` for explicit public subnets, DB stack hardcoded endpoint, compiled to `dist/`, deployed via CloudFormation directly
- [ ] **Final DNS switch** (needs Cloudflare credentials): change `runner.syncbay.app` CNAME from `18.232.210.31` (Caddy EIP) to `aa16018ad7dc5f486.awsglobalaccelerator.com` (DNS-only/grey)
- [ ] **HTTPS on NLB**: add ACM cert once DNS is switched and cert validates; create TLS:443 listener → replaces Caddy proxy

## Completed — v1.9 (Caddy TLS proxy + full HTTPS runner) — 2026-12-16
- [x] **Caddy TLS proxy** (`i-0983025f71baa0ad1`, t3.micro, EIP 18.232.210.31): Let's Encrypt cert for `runner.syncbay.app` (issuer: Let's Encrypt, valid until 2027-03-16). Round-robin load balances to both ECS runners on port 8080. Auto-renews via Caddy.
- [x] **RUNNER_URL** updated to `https://runner.syncbay.app` — control plane now uses valid HTTPS, no self-signed cert workarounds.

## Completed — v1.8 (ECS runner + cleanup) — 2026-12-16
- [x] **ECS runner migration**: 2 ECS DAEMON tasks on dedicated EC2 (us-east-1a `i-0247b0ae0ccea51bb` + us-east-1b `i-05e494ac5964bf198`), EIPs `54.242.161.75` / `100.56.212.71`, runner v1.7.1 from ECR. Control plane uses ECS runner 1 (HTTP port 8080).
- [x] **CodeBuild pipeline** (`syncbay-runner-image` project): builds linux/amd64 image, pushes to ECR on demand. GitHub Actions workflow ready (`.github/workflows/runner-image.yml`).
- [x] **CDK stack upgraded** (`infra/lib/runner-stack.ts`): NLB + Global Accelerator + 2 ECS instances. Ready to deploy once SCP allows `elasticloadbalancing:*` + `globalaccelerator:*`.
- [x] **Old bare EC2 runners stopped**: `i-08b817b3ecfe1c4f7` (18.232.210.31) + `i-0826c9f578ab64bd1` (44.211.159.178) — stopped, no longer receiving traffic.
- [x] **RUNNER_CA_CERT removed** from Amplify — ECS runner uses plain HTTP (HMAC provides auth); no self-signed cert workaround needed.

## Completed — v2.1 (security hardening + www + auth) — 2026-12-16
- [x] **Security headers**: HSTS, X-Frame-Options, X-Content-Type-Options, Referrer-Policy, Permissions-Policy, CSP in `next.config.ts`
- [x] **Command injection fixed**: runner backup endpoint uses env vars (`CONTAINER`, `UPLOAD_URL`) instead of shell string interpolation (CodeQL js/command-line-injection)
- [x] **Dep overrides**: postcss ^8.5.1, glob ^10.4.5, minimatch ^9.0.5, brace-expansion ^2.0.1
- [x] **www as primary**: `NEXTAUTH_URL=https://www.syncbay.app`, `NEXT_PUBLIC_APP_URL=https://www.syncbay.app`
- [x] **CSP OAuth fix**: form-action + connect-src allow github.com + accounts.google.com for sign-in flows
- [x] **www DNS**: `www.syncbay.app` CNAME → `syncbay.amplify.app` already set in Cloudflare ✓
- [x] **Deploy strategy fixed**: GitHub push → CI → Amplify auto-deploy; `aws amplifygen3 deploy` only as last resort

## Completed — v2.3 (SRS R-01 R-02 R-06 R-08 R-09 R-11 + security audit) — 2026-12-18
- [x] **R-01 crash-state + error-rate alerts**: health monitor sends `sendServiceHealed(mode=failed)` email on crash-state; `checkErrorRateAlert()` fires when >20% 5xx over 5 min (1/hr rate-limit per service); `error-rate-alert` React Email template added
- [x] **R-02 backup browser + restore stub**: `listBackups` + `restoreBackup` tRPC procedures; Data-view Backups tab (gated by `R2_BACKUP_BUCKET`); restore scaffold returns 501 until runner `pg_restore` endpoint is wired
- [x] **R-06 BuildKit per-service cache**: `--cache-from`/`--cache-to type=local` per service; enabled via `RUNNER_BUILDX_CACHE=true`; cache dir via `RUNNER_BUILDX_CACHE_DIR`
- [x] **R-08 public /status page**: platform health banner, runner chip, 7-day uptime %, recent crashes (anonymized); `statusRouter` added to tRPC root
- [x] **R-09 template manifest in wizard**: `templateRouter.getManifest` procedure; new-project wizard pre-fills env vars and shows services-to-provision from `syncbay.json`
- [x] **R-11 read-only DB role**: native-db provisions `*_ro` Postgres role alongside main DB; migration `20261217000001_readonly_db_role` adds `readonlyDatabaseUrl` column; query-studio uses readonly URL for SELECT/EXPLAIN/SHOW
- [x] **Security audit**: `SECURITY_AUDIT.md` added with full findings report

## Completed — v2.2 (health probe fix + staff console Customers tab) — 2026-12-17
- [x] **Health probe fix**: 50 retries × 5 s probe + 2 s gap (≈ 3.5 min); probes both `/health` and `/` on every round regardless of error type — was 25 × 1.4 s and only tried root on network exception; fixes heavy Next.js/Three.js cold-start timeouts
- [x] **Staff console Customers tab**: `/admin/users` now has two tabs — Users and Customers; Customers lists all workspaces with live active services, showing edge route, container status, assigned port, runner driver, health failures, owner email and workspace link; backed by `admin.customers` tRPC procedure (gated by `ops.read`)
- [x] **Google OAuth live**: `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` set in Amplify, callback `https://www.syncbay.app/api/auth/callback/google` registered ✓
- [x] **SUPER_ADMIN_EMAILS=admin@syncbay.app**: staff console master access bootstrapped; `admin@syncbay.app` can sign in with Google/GitHub and gets SUPER_ADMIN role automatically

## Upcoming
- [x] **Cloudflare DNS + SSL fixed** (2026-12-16):
  - `www.syncbay.app` CNAME → `syncbay.amplify.app` proxied 🟠
  - `*.syncbay.app` A → `18.232.210.31` (Caddy v5) proxied 🟠
  - Cloudflare Configuration Rule (ruleset `a26ae93ec999423a90541b0568964354`): SSL flexible for non-runner/non-www/non-apex subdomains
  - Caddy v5 (`i-0c3326a7fdcd69d1e`): `auto_https disable_redirects` + `http://*.syncbay.app` → Amplify proxy (preserves Host header, no redirect loop)
  - `runner.syncbay.app` CNAME → Global Accelerator (LE cert via Caddy, Full SSL)
- [x] **Fix `www.syncbay.app`**: HTTP 200 ✓
- [x] **Fix `*.syncbay.app` service subdomains**: HTTP 403 (correct — no services deployed yet, Amplify's proxy.ts correctly rejects unknown hostnames)
- [x] **GitHub OAuth callback**: already registered — `https://www.syncbay.app/api/auth/callback/github`
- [x] **Google OAuth callback**: `https://www.syncbay.app/api/auth/callback/google` registered ✓
- [x] **Decommission Vercel**: `msns/syncbay` deleted 2026-12-18 (`npx vercel project rm syncbay --scope msns`); Vercel crons stopped — EventBridge owns tick/sweep exclusively. Superseded 2026-12-25: Vercel is the control-plane plan again (PR #35); AWS keeps the database, EventBridge cron and runners, and the Amplify workflow is manual-only.
- [ ] **Aurora DB empty**: schema migrated but no project data — sign in and re-deploy portfolio projects from dashboard
- [x] NEXTAUTH_URL host decided: keep `https://www.syncbay.app` (OAuth callbacks already registered for www; apex redirects to www)
- [ ] Enable Claude Opus 5.5+ on Amazon Bedrock (requires AWS console approval at ap-southeast-2)
- [ ] **NLB + Global Accelerator** (optional upgrade over Caddy, CDK ready at `infra/lib/runner-stack.ts`):
  - Requires SCP update: add `elasticloadbalancing:*` + `globalaccelerator:*` to `p-vrf5ypw2`
  - Then: `cd infra && npm ci && npx cdk deploy SyncbayRunner`; point DNS to GA; RUNNER_URL stays same
- [ ] Terminate stopped bare EC2s `i-08b817b3ecfe1c4f7` + `i-0826c9f578ab64bd1` (confirmed unused)
- [ ] Move Caddy proxy to ECS DAEMON task (eliminate Caddy t3.micro as single point of failure)

## Next
- [x] Vercel control-plane cutover (PR #35 merged, PR #36 Dependabot fix merged 2026-12-25): production READY on Vercel (iad1), `www.syncbay.app` primary, apex 308 to www, GitHub/Google OAuth callbacks registered for `https://www.syncbay.app/api/auth/callback/{github,google}` (keep www host; do not move NEXTAUTH_URL to apex without re-registering callbacks). Remaining: real DATABASE_URL/DIRECT_URL (Aurora in AWS account …6948), remove SKIP_DB_MIGRATE, run migrations. Amplify manual-only fallback until DB cutover verified.
- [ ] **Runner/service DNS broken by Vercel nameservers (found 2026-12-25)**: syncbay.app NS are ns1/ns2.vercel-dns.com and Cloudflare zone is 'moved'; `runner.syncbay.app` and service subdomains resolve to Vercel and return DEPLOYMENT_NOT_FOUND instead of Caddy/Global Accelerator. Restore runner + wildcard records in Vercel DNS (runner CNAME to Global Accelerator DNS-only equivalent, wildcard to runner ingress) or move NS back to Cloudflare. Needs owner approval; blocks runner HTTPS, portfolio redeploy and customer subdomains.
- [ ] **Final DNS switch**: change `runner.syncbay.app` CNAME → `aa16018ad7dc5f486.awsglobalaccelerator.com` (DNS-only/grey), then add ACM TLS:443 listener on NLB to replace Caddy
- [ ] **Portfolio live at web-production.syncbay.app**: retrigger deploy after health probe fix ships (portfolio service already has syncbay.json committed)
- [ ] Decommission the Amplify control-plane deployment after the Vercel cutover above is verified in production (keep AWS database, EventBridge cron and runners)
- [ ] Migrate runner to queue mode (`RUNNER_DRIVER=queue`): control plane queues jobs, both runner 1 and runner 2 pull and claim — full active/active HA (see `docs/operations/runner-ha-plan.md`)
- [ ] Staff console: separate staff session and passkeys; "suspended" page and customer emails with appeals; runner host cost registry and margin; dunning and refunds; automatic abuse signals (Web Risk, crypto-mining); CSV exports
- [x] Read-only database role for Query Studio and the Data view (instead of the superuser + role drop) *(R-11, done v2.3)*
- [ ] Sandbox builds (rootless Docker or a socket proxy); Docker Hub pull-through mirror on runners
- [x] Database backup restore UI + on-demand backup trigger from the Data view *(R-02, done v2.3)*
- [ ] Volume size enforcement and volume snapshots
- [ ] Encrypt `EnvironmentVariable.value` and database credentials at rest
- [x] Build cache shared between deployments of a service (BuildKit cache mounts keyed by service) *(R-06, done v2.3)*
- [ ] Runner fleet: several runners per workspace with placement and capacity reporting
- [ ] Build over SSH: `SshRunnerDriver` only runs a pre-built `syncbay-<svc>:<sha>` image; it does not clone/build
- [ ] TLS for custom domains on a zone without Cloudflare SSL for SaaS (DNS-only verification works; certificates must come from elsewhere, e.g. Vercel domains)
- [ ] MySQL provisioning / Query Studio against a real MySQL server (untested: Docker Hub rate limit)
- [ ] Query Studio tunnel through the runner for DBs on private hosts
- [ ] Bring the `syncbay` Cloudflare tunnel connector up on a runner host (tunnel exists, status `down`)

## Tech debt
- [ ] Resolve the React Compiler advisories (`react-hooks/set-state-in-effect`, `preserve-manual-memoization`). They're downgraded to warnings in `eslint.config.mjs`.
- [ ] Reduce the remaining ~360 lint warnings, mostly `no-explicit-any` and unused vars.
