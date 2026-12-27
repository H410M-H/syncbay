# AWS free-tier audit — Syncbay (2026-12-27)

Account …6948 (SYNCBAY TECHNOLOGIES), `us-east-1`. Control plane on Vercel,
runner + RDS on AWS. Rule: **no paid AWS resource without H470H's explicit
cost approval.** Free allowances are monthly caps, not hard stops — overage
bills automatically, so every adoption below carries a guardrail.

## What we already use

| Service | Use | Cost reality |
|---|---|---|
| EC2 t3.micro + EBS 30 GB + Elastic IP | Runner (Caddy + daemon) | 12-month free tier if eligible; public IPv4 + EBS overage can bill cents |
| RDS PostgreSQL db.t4g.micro, 20 GB | Control-plane DB | Free tier if eligible, then paid; 1-day backups |
| Secrets Manager | RDS master password | ~$0.40/secret/mo — the one known non-free line |
| S3, ECR, SQS+DLQ, CloudWatch log groups | Artifacts, runner image, jobs, logs | Manual resources exist; allowances apply |
| IAM (muse-admin, agent-admin), GitHub OIDC provider | Access | Free; root MFA = authenticator app registered 2026-12-27 (passkey removed earlier that day) |
| Amplify Gen3 ×3 | Legacy apps | Monthly allowance full; upgrade = paid, not approved |

**Critical audit finding:** `SyncbayFreeTier` CDK stack has **never been
deployed**, and deploying it as-is will collide with manually created
resources (ECR `syncbay-runner`, GitHub OIDC provider, log groups, Lambda
name). It must be reconciled/imported first — do not `cdk deploy --all`.

## Added 2026-12-27 (`SyncbayFreeGuardrails`, deployed CREATE_COMPLETE, PRs #76/#78)

| Service | Allowance | Guardrail in code |
|---|---|---|
| AWS Budgets ×3 ($1/$5/$20) | Monitoring + notifications free | Alert-only (no actions), credits excluded, 80% actual + 100% forecast → admin@syncbay.app |
| Cost Anomaly Detection | No fee | Daily, ≥$5 impact, service monitor |
| CloudTrail (management events) | First copy free | Private S3, 90-day expiry, file validation, no data events, no CloudWatch delivery |
| IAM Access Analyzer | External-access findings free | Account analyzer |
| DynamoDB `syncbay-cache` | 25 RCU/WCU + 25 GB always-free | Fixed provisioned 5/5, **no autoscaling**, no PITR, TTL — rate-limit/idempotency/locks for native Cache |
| CloudWatch alarms ×3 + dashboard | 10 alarms / 3 dashboards free | Total stays ≤5 alarms; throttle + cron-error alarms → SNS |
| SNS topic | 1M publishes free | Alarm fan-out only |

## Adopt later, only with a named use + approval

- **CloudFront** (1 TB + 10M req/mo free): public assets/status page via S3
  OAC, PriceClass_100, no WAF. Risk: egress abuse past 1 TB bills — needs
  cache rules + budget alarm first.
- **Step Functions** (4,000 transitions/mo free, Standard only): deployment
  workflow orchestration for native Workflows module.
- **Lambda + EventBridge Scheduler** (1M req / 14M scheduler invocations):
  already in `SyncbayFreeTier`; cap reserved concurrency (e.g. 5), arm64,
  14-day log retention when reconciling that stack.
- **X-Ray** (100k traces/mo free): Lambda tracing when cron deploys.
- **CodeBuild** (100 small build-min/mo free): only if GitHub Actions minutes
  become the bottleneck; runner builds stay on EC2.
- **Cognito** (10k MAU free): only if Syncbay-native auth replaces NextAuth;
  do not run two auth systems.
- **SES**: pay-per-email + sandbox exit; Zoho/Resend decision first.
- **API Gateway / AppSync / S3 / EC2 / RDS allowances**: 12-month or
  credit-based, not always-free — treat as paid after eligibility ends.

## Do not enable (paid or trial traps)

GuardDuty, Security Hub, Inspector (incl. ECR enhanced scanning), AWS
Config, WAF, NAT Gateway (~$32/mo), NLB/ALB, Global Accelerator,
ElastiCache, Aurora, customer-managed KMS keys ($1/mo each), Secrets
Manager for new secrets (use SSM SecureString standard tier, free),
Route 53 hosted zones (DNS stays on Vercel), Bedrock (the ~$362 net charge
on closed …4569 is the cautionary tale), provisioned Lambda concurrency,
DynamoDB on-demand/autoscaling/PITR, CloudTrail data events.

## Exact AWS changes (approved and deployed 2026-12-27; stack CREATE_COMPLETE, SNS confirmed)

1. `cdk bootstrap aws://519613246948/us-east-1` if not already bootstrapped
   (creates CDK toolkit stack + staging bucket; cents-level S3).
2. `cdk deploy SyncbayFreeGuardrails` — creates exactly: 3 Budgets, 1 anomaly
   subscription on the account's existing `Default-Services-Monitor` (AWS
   allows only one DIMENSIONAL/SERVICE monitor per account; its ARN is set
   as `existingAnomalyMonitorArn` in `infra/cdk.json` — pass
   `-c existingAnomalyMonitorArn=` empty on a fresh account to create one),
   1 CloudTrail trail + private audit S3 bucket,
   1 Access Analyzer, DynamoDB table `syncbay-cache` (5/5 provisioned),
   3 CloudWatch alarms, 1 dashboard, 1 SNS topic. Expected cost $0/mo at
   current scale; S3 audit storage cents after free allowance.
3. SNS email subscription confirmation for admin@syncbay.app (click in Zoho).
4. Console-only, free: Billing → Free Tier usage alerts ON; cost allocation
   tags `Project`/`Component`/`CostGuard` activated; Cost Explorer enabled
   (UI free, API $0.01/request — do not script it).
5. Later, separate approval: reconcile/import `SyncbayFreeTier` (ECR, OIDC,
   SQS, Lambda cron, SSM cron secret) and set GitHub OIDC role variables,
   then delete long-lived AWS keys in GitHub and deactivate exposed IAM keys.

## Verification after deploy

Budgets visible in Billing, anomaly monitor active (needs ~24h + history),
trail logging to audit bucket, analyzer findings reviewed, DynamoDB table
5/5 with TTL, alarms OK/insufficient-data (cron not deployed yet), dashboard
renders, and a $0.00–$0.50 first bill with no surprise line items.
