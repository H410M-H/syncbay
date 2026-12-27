# Syncbay AWS implementation — free-tier-first

Account: SYNCBAY TECHNOLOGIES ending 6948, region `us-east-1`.
Control plane stays on Vercel (`www.syncbay.app`). MSNS projects are separate.
Rule: no paid AWS resource without explicit cost approval from H470H.

## Current state (2026-12-27)

See [aws-free-tier-audit.md](aws-free-tier-audit.md) for the full audit,
safe-adoption list, do-not-enable list, and exact approval checklist.

- RDS PostgreSQL (db.t4g.micro) and EC2 t3.micro runner + Elastic IP are live
  in …6948; wildcard DNS is on Vercel; runner health returns 200. The old
  Aurora cluster is gone with closed SyncbayInc (…4569) — do not recreate.
- Amplify Gen3 apps exist (msns-build, msns-home, syncbay) but the monthly
  allowance is full; upgrading Amplify is a paid change and is not approved.
- `SyncbayFreeTier` CDK stack is **not deployed** and would collide with
  manually created ECR/OIDC/log-group names; reconcile/import before deploy.
  `SyncbayFreeGuardrails` (Budgets, anomaly detection, CloudTrail, Access
  Analyzer, DynamoDB cache, alarms/dashboard) is the independently
  deployable first step — still needs explicit approval for its change set.

## Service classification

| Service | Use | Cost class | Status |
|---|---|---|---|
| RDS Postgres | Control-plane DB for Vercel/Prisma | Free tier if eligible, then paid | Creating |
| Secrets Manager | RDS master password (RDS-managed) | ~$0.40/secret/mo | With RDS |
| SSM Parameter Store | Cron secret + config (SecureString) | Standard tier free | In CDK |
| S3 | Artifacts + logs buckets, private, lifecycle | Free allowance, then per-GB | In CDK |
| SQS + DLQ | Durable jobs queue | 1M requests/mo free | In CDK |
| ECR | Runner image registry, keep 10 images | 500 MB/mo free private | In CDK |
| Lambda + EventBridge | Cron tick/sweep calling Vercel | Free allowance | In CDK |
| CloudWatch | Logs, alarms, dashboard | Free allowance, watch metrics | In CDK |
| SNS | Alarm topic | Free allowance | In CDK |
| IAM OIDC | GitHub Actions roles, no long-lived keys | Free | In CDK |
| ACM | Runner TLS certificate | Free (public certs) | Paid stack |
| SES | Email alternative to Resend | Pay per email, sandbox first | Later |
| CodeBuild | Optional image builds | Pay per build minute | Gated |
| ECS/EC2 runner + Caddy | Customer containers | **Paid** (EC2/EBS/IP) | Gated |
| NLB | Runner load balancer | **Paid** hourly + LCU | Gated |
| Global Accelerator | Anycast runner endpoint | **Paid** hourly + data | Gated |
| ElastiCache Redis | Platform Redis | **Paid** node/serverless | Gated |
| WAF | Edge protection | **Paid** per ACL/rule/request | Gated |
| Aurora Serverless v2 | Old DB | **Paid**, no free tier | Do not recreate |

## Implemented in code

`infra/lib/free-tier-stack.ts` (`SyncbayFreeTier`) creates S3 artifacts/logs,
SQS jobs + DLQ, ECR `syncbay-runner`, Lambda `syncbay-cron` with 1-minute
tick and 15-minute sweep EventBridge rules, CloudWatch alarms, SNS topic,
SSM parameter placeholder, and GitHub OIDC roles:

- `syncbay-github-cdk-diff` — pull requests, ReadOnlyAccess.
- `syncbay-github-runner-image` — main branch, ECR push only.
- `syncbay-github-deploy` — production environment, CloudFormation change
  sets for `SyncbayFreeTier` only.

Legacy brownfield/paid stacks are gated behind `-c legacyPaidStacks=true`
in `infra/bin/syncbay.ts`, so `cdk deploy --all` cannot recreate ECS/EC2,
NLB, Global Accelerator, or Aurora by accident. Their hardcoded closed-
account imports must be rewritten before any paid deployment.

## Deploy free resources (CloudShell, account …6948)

```bash
aws sts get-caller-identity
cd infra
npm ci
npx cdk bootstrap aws://519613246948/us-east-1
npx cdk synth SyncbayFreeTier
npx cdk diff SyncbayFreeTier
npx cdk deploy SyncbayFreeTier --require-approval broadening
```

Set the cron secret out of band (never commit it), matching Vercel
`CRON_SECRET`:

```bash
aws ssm put-parameter --name /syncbay/production/CRON_SECRET \
  --type SecureString --value '<paste-secret>' --overwrite
aws sns subscribe --topic-arn <AlarmTopicArn output> \
  --protocol email --notification-endpoint admin@syncbay.app
```

## RDS wiring after free-tier DB is available

1. Confirm instance class/storage are free-tier eligible in the console;
   stop if a monthly estimate appears beyond credits/free tier.
2. Copy the RDS-managed Secrets Manager password only into Vercel env:
   `DATABASE_URL` and `DIRECT_URL` on the separate `syncbay` Vercel project,
   with `sslmode=require`. Never paste it in chat or GitHub.
3. Delete `SKIP_DB_MIGRATE`, redeploy production, verify Prisma migrations,
   GitHub sign-in, `/dashboard`, and runtime logs.
4. Security group: TCP 5432 only. Vercel has no fixed egress IPs, so the DB
   is publicly reachable with TLS + strong managed password until a paid
   proxy/VPC design is approved.

## GitHub Actions migration to OIDC

After `SyncbayFreeTier` deploys, set repository variables from stack outputs
(`AWS_CDK_DIFF_ROLE_ARN`, `AWS_RUNNER_IMAGE_ROLE_ARN`,
`AWS_DEPLOY_ROLE_ARN`, `ECR_REPOSITORY_URI`), switch workflows from
`AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY` to `role-to-assume`, test on a
PR, then delete the GitHub AWS secrets and deactivate/delete exposed IAM
keys. Screenshot-exposed keys must be treated as compromised.

## Paid phase (needs explicit cost approval)

Runner rebuild order: ECR image → single EC2/ECS runner + Caddy → Elastic IP
or NLB → ACM TLS → Global Accelerator → wildcard DNS → ElastiCache only if
DB/memory fallback is insufficient → WAF/CodeBuild/SES as needed. Estimate
monthly cost in AWS Pricing Calculator and get H470H approval before each
paid resource. Keep MSNS and Syncbay projects, domains, and env separate.
