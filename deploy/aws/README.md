# Syncbay on AWS — live infrastructure

**Status: production (as of 2026-12-14).** The control plane runs fully on AWS.
The old ECS/Fargate CloudFormation plan in this directory was never deployed; see
[§ Legacy plan](#legacy-plan-not-deployed) for that content.

## Architecture

```
Browser / OAuth / webhooks
    → Cloudflare DNS (syncbay.app zone — DNS only, no proxy)
    → AWS Amplify Gen3 CloudFront distribution
    → OpenNext SSR Lambda (Next.js 16, us-east-1)
       → Aurora Serverless v2 (Prisma metadata, durable jobs, logs)
       → AWS ElastiCache Serverless (VPC-only; code falls back to DB/memory)
       → Cloudflare R2 (tenant object storage, unchanged)
       → HTTPS + HMAC → runner daemon → customer containers / volumes / DBs

EventBridge Scheduler (tick 1 min, sweep 15 min)
    → Lambda syncbay-cron (nodejs22.x, 300 s)
    → https://syncbay.app/api/cron/tick|sweep
```

Customer runners and Cloudflare Tunnels are **not** migrated — they remain as before.

## AWS resources

| Resource | Identifier |
| --- | --- |
| AWS account | `654574824569` (profile `admin`) |
| Region | `us-east-1` |
| Amplify Gen3 app | `syncbay`, environment `production` |
| Amplify default URL | `https://syncbay.amplify.app` |
| Custom domain | `syncbay.app` (Amplify Gen3, ACM cert issued) |
| Aurora cluster | `syncbay-db` |
| Aurora endpoint | `syncbay-db.cluster-c25uyqguoatx.us-east-1.rds.amazonaws.com:5432` |
| Aurora engine | aurora-postgresql 16.8, min 0.5 ACU, max 4 ACU |
| Aurora password | Secrets Manager `rds!cluster-b459a7bb-bd46-49b3-b2db-ca98348577aa` (auto-rotates) |
| Security group | `sg-0ed7c805c46314c1b` (ports 5432, 6379-6380 open) |
| DB subnet group | `syncbay-subnets` |
| ElastiCache | `syncbay-redis` / `syncbay-redis-znltty.serverless.use1.cache.amazonaws.com:6379` |
| Lambda | `arn:aws:lambda:us-east-1:654574824569:function:syncbay-cron` |
| EventBridge schedule (tick) | `syncbay-cron-tick` (rate 1 minute) |
| EventBridge schedule (sweep) | `syncbay-cron-sweep` (rate 15 minutes) |
| IAM role (Lambda) | `syncbay-cron-lambda-role` |
| IAM role (Scheduler) | `syncbay-scheduler-role` |
| SCP | `p-vrf5ypw2` (181 NotAction entries, allows ec2, rds, elasticache, lambda, scheduler, events, etc.) |

## Amplify Gen3 operations

### Deploy
```bash
cd ~/syncbay
aws amplifygen3 deploy --app syncbay --env production --profile admin --region us-east-1
```

### Build command (`amplify.jsonc`)
```
npx prisma generate && npx prisma migrate deploy && npx @aws-amplifygen3/adapter-nextjs
```
Prisma migrations run on every production build. Use `SKIP_DB_MIGRATE=1` to bypass.

### Environment variables
```bash
# List current vars
aws amplifygen3 var list --env production --app syncbay --profile admin --region us-east-1

# Set a plain var
aws amplifygen3 var set KEY value --env production --app syncbay --profile admin --region us-east-1

# Set a secret (use printf, NOT echo — echo adds a trailing newline)
printf '%s' "$SECRET_VALUE" | aws amplifygen3 var set KEY --secret --env production --app syncbay --profile admin --region us-east-1
```

**Critical:** Next.js inlines `process.env.*` server-side vars at **build time** (webpack).
`var set` values are only effective at build time — NOT injected into the Lambda at runtime.
Any `var set` change requires a full `deploy` to take effect.

### Logs
```bash
aws amplifygen3 logs get --log-type deployment --deployment-id <id> --app syncbay --env production --profile admin --region us-east-1
```

## Cron Lambda

The cron Lambda (`syncbay-cron`) is invoked by EventBridge Scheduler and calls the
`/api/cron/tick` and `/api/cron/sweep` endpoints with `Authorization: Bearer $CRON_SECRET`.

**Rotating CRON_SECRET:**
1. Generate a new secret: `python3 -c "import secrets; print(secrets.token_hex(32))"`
2. Update Lambda env: `aws lambda update-function-configuration --function-name syncbay-cron --environment 'Variables={CRON_ORIGIN=https://syncbay.app,CRON_SECRET=<new>}' --profile admin --region us-east-1`
3. Update Amplify: `printf '%s' "<new>" | aws amplifygen3 var set CRON_SECRET --secret --env production --app syncbay --profile admin --region us-east-1`
4. Redeploy: `aws amplifygen3 deploy --app syncbay --env production --profile admin --region us-east-1`

## ElastiCache note

`syncbay-redis` is VPC-only and not reachable from Amplify Gen3 Lambdas (which run outside the VPC). The code falls back gracefully to the DB resolver / in-memory store. To use ElastiCache, the Amplify app would need VPC configuration, which is not currently set up.

## Known open items

1. **`www.syncbay.app` stale CDN** — the `www` subdomain is served by an orphaned Amplify CloudFront distribution from an earlier session. It returns old code. Fix: in Cloudflare DNS, change the `www` A record to a CNAME pointing to `syncbay.amplify.app`. After that, update `NEXTAUTH_URL` in Amplify env to `https://syncbay.app` and re-register OAuth callback URLs without `www`.
2. **Runner compute** — the runner daemon still uses Cloudflare Tunnel (or none). An ECS/Lambda-based runner replacement is not yet implemented.
3. **Vercel project** — the old Vercel project is still live. Decommission after the `www` DNS fix and runner migration.
4. **Missing env vars** — `SUPER_ADMIN_EMAILS`, `POLAR_ACCESS_TOKEN`, `POLAR_WEBHOOK_SECRET`, `GROWTHBOOK_CLIENT_KEY` are not set in Amplify.

---

## Legacy plan (not deployed)

The files in this directory (`network.json`, `services.json`, `github-oidc.json`, `cron.mjs`, `Dockerfile`, `github-actions.patch`, `services.parameters.example.json`, `app-secret.example.json`) describe a private Fargate/ECS/RDS/Redis stack that was designed but never provisioned. The actual migration used AWS Amplify Gen3 instead.

The original operator setup documentation follows for reference only. **Do not follow these steps** — they describe the unused ECS plan.

<details>
<summary>Original ECS/Fargate setup instructions (not deployed)</summary>

> This was a **parallel deployment plan** for a private ECS+RDS+Redis stack with an ALB.
> No templates were deployed. The Amplify Gen3 migration happened instead.
>
> See the git history for the full original content of this file if needed.

</details>
