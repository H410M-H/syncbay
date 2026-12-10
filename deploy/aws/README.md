# Syncbay on AWS — operator setup

This is a **parallel deployment implementation**, not evidence of a completed production migration.
No templates or workflows change DNS, transfer data, disable Vercel, or deploy customer runners.
The selected target is the management account, Sydney (`ap-southeast-2`). Configure its full
account ID in the GitHub environment; do not use the separate account from the welcome email.
A dedicated workload account would provide stronger isolation; management-account deployment
was explicitly requested. Never use root credentials for deployment.

## What is included

* `network.json`: isolated two-AZ VPC, public ALB subnets, private compute/data subnets,
  one billed NAT gateway, S3 gateway endpoint. Single-NAT egress is **not** multi-AZ HA.
* `services.json`: private Fargate web/cron/migration tasks, ECR, HTTPS ALB, basic WAF IP
  rate limit, encrypted RDS Postgres, TLS/authenticated two-node Redis replication group,
  CloudWatch logs and 5xx/free-storage alarms. DB deletion protection and snapshots enabled.
* `github-oidc.json`: trust restricted to this repo's `aws-production` environment; repository-
  scoped ECR writes, ECS deployment permissions and PassRole for the two task roles only.
  No GitHub secret-reading or infrastructure-administration permissions.
* Non-root Docker web image and separate Prisma migration image. No runtime Docker socket,
  builds, privileged customer code, or local runner fallback inside the control plane.
* Default SDK-chain S3 authentication (ECS task role), native Redis routing/activity/WAF,
  ALB-only forwarded-IP trust, health route and a separate authenticated cron worker.

Defaults prioritize a small parallel environment, not production HA: web starts at **zero** tasks,
cron disabled, RDS single-AZ. Production requires `MultiAz=true`, at least two web tasks,
per-AZ NAT or equivalent egress, tested scaling and an approved cost estimate. The release
workflow currently requests one web task; adjust it with your production capacity decision.
Do not treat service-specific trial credits as a general compute budget. NAT, ALB, RDS,
Redis replicas, WAF and logging can all incur charges while web tasks are stopped.

## 1. One-time infrastructure setup (operator, not GitHub)

Run these commands in an authenticated AWS CLI session with temporary IAM/SSO credentials.
This session must be able to provision the listed services and IAM roles. Never send its
credentials to an agent, put them in GitHub, or commit them. AWS credentials are not connected
to Vercel Agent; all live provisioning remains an operator step.

```sh
export AWS_REGION=ap-southeast-2
# Enter the management account's 12-digit ID here (not a credential).
export EXPECTED_AWS_ACCOUNT_ID='<management-account-id>'
test "$(aws sts get-caller-identity --query Account --output text)" = "$EXPECTED_AWS_ACCOUNT_ID" || exit 1
aws cloudformation deploy --region "$AWS_REGION" --stack-name syncbay-network \
  --template-file deploy/aws/network.json
aws cloudformation describe-stacks --stack-name syncbay-network --query 'Stacks[0].Outputs'
```

Before deploying the services stack:

1. Obtain a **DNS-validated ACM certificate in Sydney** for the staging control-plane host.
   Later, production needs apex, `www`, `cname` and `*.syncbay.app` coverage as appropriate.
   A wildcard does **not** cover the apex or arbitrary customer domains. Do not change
   authoritative nameservers just to validate ACM; add validation records at the current DNS provider.
2. Create two Secrets Manager secrets **in the AWS console**. Enter values there yourself:
   * Redis JSON: key `password`, a new 32+ alphanumeric password (16–128 allowed by Redis auth).
   * App JSON: every key listed in `app-secret.example.json`. Optional integrations may have
     empty string values, but the keys must exist or ECS secret injection fails. Keep existing
     NextAuth/terminal secrets across cutover to preserve sessions; match the runner HMAC secret.
     Do not populate R2 credentials in the S3 app. Secret ARNs, not values, go in stack parameters.
3. Copy `services.parameters.example.json` to an ignored `services.parameters.json`, filling
   in VPC/subnet outputs, certificate/secret ARNs and staging HTTPS origin. Image URIs initially
   use the provided placeholder: desired count is zero, so they are not pulled. AWS creates the
   actual ECR repository in this stack. **Keep `CronEnabled=false`.**

```sh
aws cloudformation create-stack --stack-name syncbay-services \
  --template-body file://deploy/aws/services.json \
  --parameters file://deploy/aws/services.parameters.json --capabilities CAPABILITY_IAM
aws cloudformation wait stack-create-complete --stack-name syncbay-services
aws cloudformation describe-stacks --stack-name syncbay-services --query 'Stacks[0].Outputs'
```

4. Populate `DATABASE_URL` and `DIRECT_URL` in the app secret using the database endpoint.
   The RDS-managed admin password is held in the output secret ARN; do not copy it into chat.
   Create a restricted application DB role and a separate migration role from a controlled
   VPC administrative session. `DIRECT_URL` uses migration privileges; application traffic
   uses the restricted role. Require TLS (`sslmode=require`; configure CA verification for
   stricter identity checks). This template does not automatically create Postgres roles.
5. Set `PLATFORM_REDIS_URL` in that secret to `rediss://:<password>@<RedisHost>:6379` using
   the Redis password entered above. Customer `REDIS_URL` values are unrelated.
6. Point **only the staging hostname** at the ALB (Route 53 alias, or CNAME with the current
   DNS provider). This template intentionally has no DNS records. Never move the production
   wildcard at this stage. Wait for the certificate and staging DNS to resolve correctly.

The execution role reads app secret values for injection; the application task role does not
read Secrets Manager. These templates assume Secrets Manager's default AWS-managed key;
a customer-managed KMS key needs an explicitly scoped `kms:Decrypt` grant. Secret updates
require a new ECS deployment. Do not use `cloudformation update-stack` blindly after the
workflow has registered task revisions: reconcile the image/task revision drift first.

## 2. Install workflow changes and connect GitHub with OIDC

The publishing integration cannot write `.github/workflows/` files. The complete deployment
workflow and CI additions are provided as **`deploy/aws/github-actions.patch`**, not installed
workflows. After merging this PR, apply and commit the patch yourself using your normal GitHub
workflow-authorized account (no new access token needs to be shared with the agent):

```sh
git apply --check --unidiff-zero deploy/aws/github-actions.patch
git apply --unidiff-zero deploy/aws/github-actions.patch
git add .github/workflows/aws-deploy.yml .github/workflows/ci.yml
git commit -m "ci: enable guarded AWS deployment workflow"
git push
```

Review the patch before applying. If main's CI changed meanwhile, resolve it manually rather
than overwriting intervening changes. The action does not exist until you apply this patch.
Changing the Vercel GitHub App installation permissions does not fix this limitation.


Use the stack outputs to populate `github-oidc.parameters.example.json`, copied to an ignored
`github-oidc.parameters.json`. Task families are `syncbay-services-web`, `syncbay-services-cron`,
and `syncbay-services-migration` for the stack name above. If the GitHub OIDC provider already
exists, supply its ARN; otherwise leave `ExistingProviderArn` empty. Do not create duplicates.
Set `OidcSubject` to this repository's **exact** environment subject ending in
`:environment:aws-production`. GitHub repositories created after July 15, 2026 (or opted in)
use immutable owner/repository IDs in that subject; do not guess a legacy name-only claim.
See [GitHub OIDC subject formats](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-aws).
The template requires an explicit subject and never trusts a wildcard repository.

```sh
aws cloudformation create-stack --stack-name syncbay-github-oidc \
  --template-body file://deploy/aws/github-oidc.json \
  --parameters file://deploy/aws/github-oidc.parameters.json --capabilities CAPABILITY_IAM
aws cloudformation wait stack-create-complete --stack-name syncbay-github-oidc
aws cloudformation describe-stacks --stack-name syncbay-github-oidc --query 'Stacks[0].Outputs'
```

In GitHub create environment **`aws-production`** with required reviewer approval and
**main-only deployment branch** restrictions. This is essential: OIDC trusts the environment
claim, not a branch claim. Set these environment **variables**, not credential secrets:

| Variable | Value |
| --- | --- |
| `AWS_ACCOUNT_ID` | Management account's full 12-digit ID |
| `AWS_DEPLOY_ROLE_ARN` | OIDC stack `DeployRoleArn` |
| `AWS_ECR_REPOSITORY` | Services stack `RepositoryUri` |
| `AWS_ECS_CLUSTER` | `Cluster` (or `ClusterArn`) |
| `AWS_WEB_SERVICE` | `WebService` name |
| `AWS_CRON_SERVICE` | `CronService` name |
| `AWS_MIGRATION_TASK_FAMILY` | `syncbay-services-migration` |
| `AWS_APP_URL` | Same staging origin as `AppOrigin`; inlined into public build |
| `STRIPE_PUBLISHABLE_KEY` | Optional Stripe **publishable** key; never the secret key |

Run **Deploy AWS** manually on main with `enable_cron=false`. It validates code, builds
amd64 web/migration images, pushes unique immutable tags, runs Prisma migrations in the VPC,
checks exit status, updates ECS and verifies the exact task revision (not just stability).
The action has no DNS or infrastructure privileges. If the action fails after registration,
inspect ECS before retrying. A re-run uses a fresh immutable tag. Database migrations are
forward-only and not automatically undone by a service rollback.

## Verification and remaining cutover work

Follow [migration plan](../../docs/operations/aws-migration.md). A healthy ALB target proves
only process readiness. It does not prove database access, Stripe/Polar, OAuth, live proxying,
WebSockets, file uploads or correct tenant isolation. Test these against AWS before any cutover.
Docker builds, real ECS runs, RDS restore, Redis TLS, S3 authorization and DNS/TLS acceptance
must be verified in your AWS account; offline tests and cfn-lint cannot establish those outcomes.

## Sources

* [ECS execution role and secret access](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/task_execution_IAM_role.html)
* [ECS ALB requirements](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/alb.html)
* [ECS secret injection and rotation](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/secrets-envvar-secrets-manager.html)
* [Next.js self-hosting](https://nextjs.org/docs/app/guides/self-hosting)
