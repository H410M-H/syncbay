# Syncbay runner on AWS ECS (EC2 capacity)

This is the target runbook for moving the runner/data plane from the current single-host deployment to AWS. **It is a migration plan, not a claim that the ECS runner is live.** The control plane is on Vercel (Amplify era superseded 2026-12-25); the live runner is one EC2 host + Caddy reached via the signed Syncbay edge proxy. This ECS plan is not live.

## Why ECS on EC2

The runner builds untrusted customer repositories with Docker/BuildKit, starts long-lived app and database containers, mounts persistent data, and allocates host ports. A Lambda function or Fargate task is not a drop-in replacement. This design uses an ECS cluster backed by dedicated EC2 container instances, with an ECS task in `host` network mode and a Docker socket mount. Treat the runner host as privileged, single-purpose infrastructure.

## Target topology

```text
Amplify SSR Lambda (control plane)
    └─ HTTPS + HMAC ─▶ public ALB :443 ─▶ private ECS/EC2 runner :8080
Cloudflare Tunnel connector (on the runner host)
    └─▶ app containers on private host ports 10000–60000
ECS/EC2 host EBS volume
    └─▶ runner state, customer volumes and Docker data (backed up separately)
```

- Use a dedicated ECS cluster and EC2 Auto Scaling group in private subnets. Do not run control-plane or unrelated tenant workloads on these instances.
- Put an internet-facing ALB in public subnets with an ACM certificate. Its target group is `instance` type and forwards to runner port 8080. The instance security group permits 8080 only from the ALB security group; do not expose Docker, SSH or customer app ports publicly.
- Keep `runner.syncbay.app` DNS-only in Cloudflare and point it to the ALB DNS name. The runner API is protected by the existing HMAC signature, timestamp and nonce checks; the ALB is transport, not application authorization.
- Run the Cloudflare Tunnel connector on the runner host (or an equivalent host-networked service) so customer service traffic continues to use the existing ingress model. Do not route customer traffic directly to the public runner API.
- Attach persistent EBS storage for runner state and customer data. Configure encrypted snapshots and a tested restore procedure before moving any production database or volume. An ECS task replacement alone does not preserve host Docker volumes.
- Keep the old runner host and its tunnel available as the rollback target until data, routing, deployment and health checks pass through a soak period.

## ECS task requirements

Register the task definition from [`task-definition.example.json`](./task-definition.example.json) after replacing its image, IAM role and Secrets Manager ARNs. Requirements:

- EC2 launch type, `host` network mode, `privileged: true`, Docker socket bind mount, persistent host data/workspace mounts.
- `RUNNER_HOST=0.0.0.0`, `RUNNER_PORT=8080`, `RUNNER_AUTO_UPDATE=false`; deploy immutable runner images through ECR and ECS instead of having the container pull/build its own updater image.
- Put `RUNNER_SECRET` and the Cloudflare Tunnel token in Secrets Manager and inject them with ECS `secrets`. Never commit real values or put them in task-definition plaintext environment entries.
- The ECS task execution role needs ECR image-pull and CloudWatch Logs permissions. The task role should be minimal; no broad account permissions. Use IMDSv2, encrypted EBS, and a dedicated security group.
- Configure ALB health checks for `GET /health` on port 8080. The control plane uses `RUNNER_URL=https://runner.syncbay.app`, `RUNNER_DRIVER=webhook` and the same `RUNNER_SECRET` value.

## Image release

Build and push an immutable image from the repo root using the AWS account's ECR repository and a Git commit SHA tag:

```bash
aws ecr get-login-password --region us-east-1 \
  | docker login --username AWS --password-stdin <account-id>.dkr.ecr.us-east-1.amazonaws.com

docker buildx build --platform linux/amd64 \
  -f runner/Dockerfile \
  -t <account-id>.dkr.ecr.us-east-1.amazonaws.com/syncbay-runner:<git-sha> \
  --push runner

aws ecs register-task-definition --cli-input-json file://task-definition.json --region us-east-1
aws ecs update-service --cluster syncbay-runners --service syncbay-runner \
  --task-definition syncbay-runner --force-new-deployment --region us-east-1
aws ecs wait services-stable --cluster syncbay-runners --services syncbay-runner --region us-east-1
```

Do not use `latest` for production rollouts. Pin the deployed image to a commit tag, record the prior task-definition revision, and verify that the service stabilizes before changing Amplify configuration.

## Staged migration checklist

1. **Inventory:** record the old runner version, active deployment IDs/ports, customer DBs, persistent volumes, Cloudflare Tunnel connector, environment variables and EBS/host disk usage. Do not copy secrets into logs or tickets.
2. **Provision isolated staging:** ECS EC2 capacity, ALB/ACM, ECR, CloudWatch log group, Secrets Manager entries, EBS data volume/snapshot policy and a staging tunnel. Verify security groups and IAM before attaching production credentials.
3. **Acceptance test:** register the staging runner and test clone/build, each supported builder, HMAC auth, health checks, deployment logs/SSE reconnect, terminal, managed database connectivity, volume read/write, tunnel reload, restart, stop, rollback and runner-host reboot.
4. **Data rehearsal:** back up and restore each managed database and volume to the AWS runner. Compare table counts, key manifests and checksums. Preserve domain/port behavior and test app-to-database private networking. Do not send production customer writes to both runners.
5. **Canary:** move one low-risk service after a customer/data owner approves. Observe deployment success, 5xx, runner capacity, disk, Docker state, ALB target health and CloudWatch logs.
6. **Production cutover:** schedule a write freeze for stateful services, take final backups/snapshots, move data, switch `RUNNER_URL`/secret in Amplify, deploy the control plane, then verify service hosts through Cloudflare Tunnel. Monitor before proceeding to the next service.
7. **Rollback:** if checks fail, freeze writes, restore the prior runner URL and secret in Amplify, redeploy, and route traffic back to the old host. Reconcile any writes made after cutover before resuming.
8. **Retirement:** only after the soak and restore test, disable the old host's updater and tunnel connector, snapshot its storage, and decommission it.

## Operations

- ECS deployment state: `aws ecs describe-services --cluster syncbay-runners --services syncbay-runner --region us-east-1`
- Recent runner logs: `aws logs tail /ecs/syncbay-runner --follow --region us-east-1`
- Force a rollback by updating the ECS service to the previously recorded task-definition revision, then wait for service stability.
- Runner `/health` reports version and build toolchain. ECS/CloudWatch is authoritative for task restarts and image deployment status; do not rely on the legacy in-container updater for ECS deployments.

## Security note

Mounting `/var/run/docker.sock` and running privileged enables the runner to create host containers and is equivalent to host-level control. Use dedicated EC2 capacity, restrict operator access through Systems Manager Session Manager, enforce tenant isolation/network controls, patch the host AMI, and maintain encrypted backups. The planned per-environment Docker network isolation and sandbox-build work remain separate release gates; do not represent this runner architecture as a hardened multi-tenant sandbox until those gates pass.
