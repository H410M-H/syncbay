# AWS migration: history and open items

**Status: live as of 2026-12-14.** The control plane runs on AWS Amplify Gen3 (us-east-1).
See [`deploy/aws/README.md`](../../deploy/aws/README.md) for the live infrastructure reference.

## What actually happened

The migration used **AWS Amplify Gen3** (not the ECS/Fargate plan below). Key changes:

| Component | Before | After |
| --- | --- | --- |
| Control plane hosting | Previous serverless host | AWS Amplify Gen 3, us-east-1 |
| Database | Previous managed PostgreSQL | Aurora Serverless v2 (aurora-postgresql 16.8) |
| Redis / L2 cache | Upstash REST | AWS ElastiCache Serverless (VPC-only; not reachable from Amplify SSR, so code falls back to DB/memory) |
| Cron jobs | Previous host scheduler | EventBridge Scheduler → Lambda `syncbay-cron` |
| DNS | Cloudflare | Cloudflare (unchanged) |
| R2 buckets | Cloudflare R2 | Cloudflare R2 (unchanged) |
| Runner / tunnel | Cloudflare Tunnel | Cloudflare Tunnel (unchanged) |

**Open items (cutover not yet verified):**
- Verify that `www.syncbay.app` points to the current Amplify app and serves the same release as `syncbay.app`. If `www` is still mapped to the stale A-record origin, replace only that record with the documented Amplify CNAME and keep ACM validation records intact. Set Amplify `NEXTAUTH_URL=https://syncbay.app`, update OAuth callbacks, and test both hosts after DNS propagation.
- The runner still uses the existing single-host Linux deployment and Cloudflare Tunnel. AWS ECS on dedicated EC2 capacity is the documented target, not live yet; complete staging, persistent-data restore rehearsal, authenticated ingress testing and rollback checks before moving production traffic.
- EventBridge Scheduler → Lambda is the intended AWS cron owner. The last Vercel account check also showed active `/api/cron/tick` and `/api/cron/sweep` schedules. Verify recent invocations and production database ownership before changing either scheduler; never allow both to run against the same production database.
- `SUPER_ADMIN_EMAILS`, `POLAR_ACCESS_TOKEN`, `POLAR_WEBHOOK_SECRET`, `GROWTHBOOK_CLIENT_KEY` were not present in the Amplify environment inventory. Confirm whether each feature is used, then set only the required values.
- `.github/workflows/amplify-build.yml` is deliberately a build check, not a release workflow. Production deployment follows the Amplify Gen 3 CLI/runbook; do not present CI success as a production deploy.
- Credentialed CI deployment is not configured. If adding it later, use GitHub OIDC with a confirmed least-privilege role in the documented AWS account; do not add long-lived access keys or restore the former mismatched role.
- The repository no longer contains Syncbay's Vercel hosting/deployment config; the Vercel project and its externally configured schedules have intentionally not been changed. Preserve that legacy project and its schedules until DNS, OAuth, runner, webhook and cron ownership are verified and the rollback window closes. Retire the project only as a separate, explicitly approved operational step.

---

## Original ECS/Fargate plan (not deployed)

The content below describes the ECS/Fargate/RDS/Redis CloudFormation plan that was designed but
never provisioned. It is preserved for reference only. The `deploy/aws/*.json` files remain in
the repository but were not used.

### Architecture and boundaries (ECS plan)

```text
Browser / OAuth / Stripe & Polar webhooks
    -> current authoritative DNS (Route 53 only after a separate delegation migration)
    -> ACM TLS / ALB / AWS WAF
    -> private ECS Next.js control plane (existing tRPC + NextAuth)
       -> encrypted RDS Postgres (Prisma metadata, durable jobs, logs, leases)
       -> private TLS Redis (routes, activity, tenant rate counters)
       -> private S3 tenant buckets (task-role SDK credentials / presigned URLs)
       -> HTTPS + HMAC -> existing Linux runners -> customer containers / volumes / DBs
Cron ECS worker -> authenticated HTTPS cron routes on the control plane
GitHub -> OIDC deploy role -> ECR -> migration task -> ECS rollout
```

There is no per-tenant ALB rule: the existing Next.js proxy resolves registered hosts and
forwards to a signed runner target port. An ALB does not create connectivity to machines
behind NAT. Retain Cloudflare Tunnels for customer/self-hosted runner connectivity for now.
A Cloudflare-free runner ingress requires a separately designed and tested reverse-tunnel
or private-network gateway. Plain ECS/Fargate tasks are **not** drop-in replacements for
this privileged Docker-building runner. No optional AWS-managed builders are implemented.

The app supports S3 without R2 keys and native Redis without Upstash REST. Existing R2 and
Upstash remain supported during transition. Cloudflare custom-domain certificate provisioning
and tunnel synchronization still use the current implementation. Full removal of managed
Cloudflare DNS/custom TLS requires a separate ACM/custom-domain lifecycle implementation
and acceptance tests. Do **not** mark the entire AWS-only target architecture complete yet.

### Preflight inventory (ECS plan)

- Confirm management-account ID, region, budget, data residency, RPO/RTO and downtime tolerance.
  Costed production sizing and account-level cost alarms must precede live provisioning.
- Inventory authoritative nameservers and **all** DNS records (MX/TXT/CAA/DNSSEC, runner hosts,
  OAuth callbacks, verification records, apex/www/cname/wildcard, custom tenant domains).
  The database origin must be discovered; do not assume Cloudflare hosts Postgres.
- Inventory Vercel env **names** and recreate values directly in Secrets Manager. The supplied
  JSON covers standard integrations; compare against the actual environment for custom settings.
  Missing optional secret JSON keys prevent ECS startup even if that integration is disabled.
- Inventory metadata DB version/extensions/size, live writes, pending deployments, subscriptions,
  object buckets/counts/bytes, Redis functions, and all runner endpoints/versions.
- Preserve NEXTAUTH_SECRET, terminal-token secret, runner HMAC secret and stable public URLs
  during the migration. Stage OAuth/billing with test credentials; never replay production payments.
- Ensure RUNNER_URL remains a working HTTPS endpoint when the wildcard moves. A runner URL
  that resolves back to the new ALB can cause a proxy loop: preserve an explicit runner DNS
  record to its tunnel origin. Keep RUNNER_FALLBACK_LOCAL=false.

### Staging acceptance gates (ECS plan)

- Validate templates and build images. Run offline `npm run test:aws`, `test:r2`, `test:edge`,
  `test:proxy-auth` plus all existing CI gates. These do not prove live cloud integration.
- Deploy against an isolated restored metadata DB and test credentials, never concurrently
  orchestrate the real production runners from an unredacted cloned production database.
  Disable production webhooks/cron and use a dedicated staging runner and object buckets.
- `/api/healthz` returns 200 through ALB; an unauthenticated cron request is 401.
- Register/sign in, GitHub authorization and private-repo deployment, status polling, SSE log
  reconnect, terminal, deploy/stop/restart/rollback, managed customer DB access and file uploads.
- Test paid/failed/retried Stripe and Polar webhooks: one credit grant per event. Endpoints are
  `/api/webhooks/stripe` and the existing Polar webhook route, **not NextAuth endpoints**.
- Native Redis activity prevents idle sleep; route updates propagate across two web tasks;
  WAF counters are shared, and Redis outages use existing fallbacks. ALB task security groups
  must not allow direct public access; `INGRESS_PROVIDER=alb` trusts only its rightmost appended
  peer. Do not put CloudFront or another proxy before ALB without revisiting this trust model.
  Geo restrictions are not derived from spoofable CF headers on AWS; design a trusted geo source
  before relying on GEO_BLOCK rules there. The baseline AWS WAF is only an IP rate limit.
- Test presigned S3 upload/list/download/delete with the ECS role and strict tenant authorization.
  Storage credentials stay inside the control plane. S3 default encryption/private access is not
  a substitute for auditing account public-access settings and any existing bucket policies.
- Validate large uploads, SSE > ALB idle interval, WebSockets and customer apps using real traffic.
  Automatic Next.js proxy behavior is not proof that every bidirectional protocol works.
- Current app source has no tag/path revalidation or shared ISR dependency. Before introducing
  ISR or Server Actions, implement the corresponding multi-instance cache/tag/encryption-key
  coordination rather than assuming the platform route cache covers Next.js internals.

### Data migration notes (ECS plan)

1. Rehearse a logical Postgres backup/restore (or DMS with a tested final-write freeze) into
   RDS, preserving Prisma migration history. Compare table counts, constraints, monetary totals,
   timestamps, job leases and representative rows. Use encrypted transfer/storage and avoid
   logging connection strings. Never use `prisma db push` as a production migration strategy.
2. For each R2 bucket, reserve the **same persisted bucket reference** in S3 before copying.
   `r2BucketRef` remains the database column for compatibility. Existing bucket names may not
   be globally available in S3: if a name is owned elsewhere, stop and plan an explicit metadata
   mapping; do not silently generate a different reference. Copy every object/page and required
   content metadata. Compare key manifests, byte totals and checksums (ETags alone may differ
   with multipart/encryption). Presigned URLs issued against R2 are temporary and must be reissued.
3. Rebuild Redis from the DB after switching; do not migrate stale route entries. Old Upstash
   activity can be lost: retain Service.lastRequestAt and temporarily disable scale-to-zero until
   activity is warm. Existing customer database/volume data stays on the runners.
4. During the final write freeze, stop new deploys/payments where necessary, drain in-flight jobs,
   disable the old cron owner, and take the final DB/object delta. Verify integrity before writes resume.
5. Point **both** rollback-capable control planes at the same final authoritative DB/object store
   before serving mixed traffic. A weighted-DNS canary across independently writable databases
   is unsafe. Resolve schema and object-store rollback compatibility before this event.

### DNS / production cutover (ECS plan)

- Start with the existing authoritative DNS provider. Create/delegate a Route 53 hosted zone
  only after the full zone is copied, DNSSEC changes are planned and every record is verified.
  Nameserver delegation and changing an A/alias record are different operations.
- Use an issued regional ACM certificate with explicit apex + wildcard coverage as needed.
  An arbitrary custom domain needs its own validated certificate/certificate lifecycle; the
  `*.syncbay.app` certificate does not cover it. Leave customer custom-domain ingress untouched
  until equivalent AWS certificate management is implemented and tested.
- Test the production host with controlled DNS/Host overrides first. Change AppOrigin and public
  build URL for the production release. Validate cookie scope/OAuth redirects/Stripe+Polar URLs.
- Cron ownership must be verified before changing schedules. The EventBridge Scheduler → Lambda
  worker is configured for tick (1 minute) and sweep (15 minutes); the last Vercel account check
  also showed active schedules for these same routes. `vercel.json` is no longer in this repository,
  but that does not remove or disable schedules already configured in the Vercel project. Confirm
  successful AWS invocations and exactly one production owner before manually pausing the legacy
  Vercel schedules. The AWS worker uses one replica and no overlapping same-route requests per
  process; aborted HTTP calls or restarts can leave work in flight, so DB idempotency remains essential.
- Lower TTLs well beforehand, then switch apex/www and, **only after runner ingress is tested**,
  the wildcard. An ALB target group swap cannot route back to Vercel by magic.
- Observe 5xx, p95, DB pool/locks/connections, webhook failures, ECS task health, Redis auth,
  queue age and tenant routing. Route 53 weighted DNS is coarse, cached and not request canarying.
- Preserve the legacy Vercel project and the old runner/tunnel configuration during the rollback window. The repository's Vercel deployment config has been removed, so do not assume a fresh Vercel deployment can be produced from this branch.

### Rollback and incidents (ECS plan)

**Failed ECS rollout:** deployment circuit breaker keeps/restores the last healthy web revision.
The workflow checks the exact revision so rollback is reported as a failed release, not success.
Use `aws ecs describe-services` and CloudWatch logs to establish state before retrying.
The initial deployment has no prior healthy revision; correct configuration and redeploy.

**Application rollback:** record previous web/cron task ARNs before releasing. Stop the AWS cron
owner if reverting cron ownership, then `aws ecs update-service --cluster <cluster> --service
<web-service> --task-definition <previous-arn>` and wait for stability. Repeat for cron as needed.
Do not undo migrations automatically; verify old code against the current schema first.

**DNS rollback:** restore the recorded origin records. Keep the same final authoritative DB and
compatible S3 storage so DNS rollback does not discard writes. If DB rollback is necessary,
freeze writes again and reconcile the post-cutover delta before redirecting anything.
Never simply point the old app at a stale pre-cutover snapshot.

**RDS incident:** snapshot/PITR restore creates a new instance; validate it in private subnets,
apply SGs and update the app secret endpoint, then restart tasks. Test this process before launch.
**Redis incident:** check TLS/auth/SGs, warm routes from Postgres; temporarily suspend scale-to-zero.
**Secret rotation:** update Secrets Manager then force new ECS deployments; runner HMAC rotation
must be coordinated with every runner. Revoke confirmed leaked tokens at the issuer. Do not claim
that a token has been revoked merely because it is old or appears in a document. History cleanup
is a separate review and does not replace revocation.

Before decommissioning anything, add paging/SNS alarm actions, tested CloudTrail/audit coverage,
backup restore exercises, account budgets, per-AZ egress HA, scaling policies and a sustained
production soak. Baseline alarms in the template do not page anyone yet. Keep a signed-off
checklist of actual evidence; no production acceptance step is inferred from an offline build.
