# AWS free-tier architecture (Polar era)

How Syncbay uses AWS while staying at/near $0. Current truth: control plane
on Vercel, database on RDS PostgreSQL, one EC2 runner host, Polar for all
billing. Everything below is either already the pattern in use or a
free-tier-safe addition; nothing here authorises spending — each item
needs founder approval before it is created in a live account, and no
secret values belong in this file.

## Scheduling: EventBridge Scheduler + Lambda (dunning & crons)

- **EventBridge Scheduler** schedules are free for the first 14M
  invocations/month (effectively unlimited for us). One schedule per job:
  - `syncbay-dunning-daily` — daily, invokes the dunning Lambda (below),
    which calls `GET https://www.syncbay.app/api/cron/dunning` with
    `Authorization: Bearer <CRON_SECRET>`.
  - Existing tick (1 min) / sweep (15 min) schedules keep calling
    `/api/cron/tick` and `/api/cron/sweep`; dunning also runs inside the
    sweep, so a missing daily schedule cannot silently disable it.
- **Lambda** free tier: 1M requests + 400k GB-seconds/month, always free.
  The cron-caller Lambda is ~20 lines (fetch + header), 128 MB, seconds of
  runtime — comfortably $0. Keep functions single-purpose, no provisioned
  concurrency (that bills), no SnapStart unless needed.
- Scheduler → Lambda needs an execution role scoped to that one function;
  the Lambda's only secret is `CRON_SECRET`, read from SSM (below), never
  hardcoded in the function or this repo.

## Webhook durability: SQS + DLQ

- Polar webhooks land on Vercel (`/api/webhooks/polar`) and are
  deduplicated in Postgres (`polar_webhook_events`), so SQS is **not**
  required today. If webhook volume or Vercel outages ever make an
  ingest queue worthwhile: one **SQS standard queue** (1M requests/month
  free) in front of a Lambda that replays to the same endpoint, plus a
  **dead-letter queue** with `maxReceiveCount` ~5 and a CloudWatch alarm
  on DLQ depth > 0. Standard queues only — FIFO costs more and ordering
  is already handled by idempotency keys.
- Do not add SQS "just in case": an unused queue with a DLQ nobody watches
  is worse than the current direct path.

## Secrets: SSM Parameter Store SecureString

- **SSM Parameter Store** standard parameters are free (SecureString
  included, KMS `aws/ssm` key). Use it for Lambda-held secrets
  (`CRON_SECRET`) and any AWS-side config. Advanced parameters and
  **Secrets Manager** ($0.40/secret/month + API calls) are avoided —
  Vercel env vars remain the control plane's secret store, SSM only
  serves AWS-side components.
- IAM: each Lambda role gets `ssm:GetParameter` on its exact parameter
  ARN only. No wildcard `ssm:*`, no long-lived access keys for humans —
  console/CLI via IAM Identity Center or short-lived sessions.

## Observability: CloudWatch + SNS + Budgets

- **CloudWatch**: basic metrics are free; alarms: 10 free. Keep to the
  few that matter — Lambda errors (dunning/cron callers), DLQ depth,
  RDS CPU/storage, EC2 status check. Log retention set explicitly
  (7–14 days) so log storage (first 5 GB free) never creeps; do not ship
  application logs to CloudWatch when Vercel/Sentry already hold them.
- **SNS**: first 1M publishes / 1,000 email notifications free. One topic
  (`syncbay-alerts`) → founder email for the alarms above. No SMS (bills
  per message).
- **AWS Budgets**: first 2 budgets free. One monthly cost budget at a
  near-zero threshold (e.g. $1, then $5) with email alerts at 50/80/100%
  forecast/actual — this is the guardrail that catches every other item
  on this page if it starts billing. Also enable **Cost Explorer**
  anomaly alerts (free tier) if available on the account.

## Backups: S3 + lifecycle

- **S3** free tier (12 months): 5 GB standard. Database backups (weekly
  job in the sweep) go to a private bucket with:
  - lifecycle: transition to **S3 Glacier Instant Retrieval** after
    30 days, expire after 90–180 days (retrieval fees apply — backups are
    write-mostly, that is the point);
  - versioning off for backup objects (lifecycle + immutability via
    bucket policy is enough at this scale), block all public access,
    default encryption (SSE-S3, free);
  - no cross-region replication (bills transfer + storage).
- After the 12-month free tier, a few GB in Glacier IR is cents/month —
  still cheaper than any snapshot service.

## Email: SES near-free (only if Resend limits bite)

- Current transactional email is Resend. **SES** is $0.10/1,000 emails
  (first 3,000/month free when sending from EC2/Lambda) — near-free, not
  free. Only move if Resend's free tier becomes the constraint; dunning
  mail volume is tiny either way. If SES is adopted: verify the domain
  (DKIM/SPF/DMARC), request production access, keep bounce/complaint
  handling on SNS.

## Explicitly avoid (free-tier traps)

| Service | Why not |
| --- | --- |
| NAT Gateway | ~$32/month + data — the classic free-tier killer. Runner/EC2 uses public subnet + security groups. |
| WAF | $5/web ACL + $1/rule/month. Vercel/Cloudflare edge already fronts the app. |
| Secrets Manager | Per-secret monthly fee; SSM SecureString is free (above). |
| DynamoDB on-demand | No always-free allowance worth relying on at our scale; Postgres (RDS) already holds state. Provisioned 25 RCU/WCU is free but adds a second datastore for nothing. |
| Aurora Serverless | Minimum ACU billing; RDS `db.t4g.micro` free tier is the current truth. |
| ElastiCache / MemoryDB | No free tier; in-process/DB fallbacks exist. |
| ALB/NLB | Hourly + LCU billing; Caddy on the runner + Vercel edge cover routing. |
| EKS/ECS Fargate always-on | Control-plane/task billing; single EC2 runner is the model. |
| CloudWatch Logs ingestion at volume | $0.50/GB after 5 GB; keep retention short, logs in Vercel/Sentry. |
| Route 53 health checks / Resolver | Per-check billing; status monitoring is external (Instatus). Hosted zone $0.50/month if ever needed — DNS currently lives elsewhere. |
| KMS customer-managed keys | $1/key/month; AWS-managed keys are free. |
| Data transfer out | 100 GB/month free; watch EC2 egress — the runner serving customer traffic is the main cost risk, Budgets alarm covers it. |

## Checklist (founder-gated, in order)

- [ ] AWS Budgets $1/$5 alerts + SNS alerts topic → founder email.
- [ ] SSM SecureString for `CRON_SECRET`; dunning Lambda + daily
      EventBridge Scheduler schedule; verify a manual invoke returns
      `{ ok: true }` from `/api/cron/dunning` (no past-due workspaces =
      empty outcomes, still a pass).
- [ ] CloudWatch alarms: dunning Lambda errors, RDS storage/CPU, EC2
      status check. Log retention 14 days on every log group.
- [ ] S3 backup bucket lifecycle (Glacier IR @30d, expire @180d) +
      public-access block verified.
- [ ] Only if needed later: SQS webhook queue + DLQ, SES domain setup.
