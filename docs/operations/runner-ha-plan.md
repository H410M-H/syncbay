# Runner HA Plan

## Why the current setup is a SPOF

`RUNNER_URL` points at a single EC2 instance. When it goes down:
- All new deployments fail (preflight throws `RUNNER_NOT_CONFIGURED`).
- The cron's `monitorServiceHealth()` tries to restart customer services but the runner won't answer, so services stay down.
- The health-monitor guard (`skipped while runner /health is down`) means no auto-heal attempts are made at all.
- Recovery is fully manual: SSH in and restart, or change `RUNNER_URL` and redeploy the control plane.

---

## Option A — Active/Standby with DNS failover (simpler, ~5–15 min RTO)

### Provisioning the standby

1. Launch a second EC2 t3.large from the same AMI (`ami-0f293769d5acd59b0`) in us-east-1.
2. Copy `/opt/syncbay/deploy/alibaba-ecs/.env` from runner 1 to runner 2 (same `RUNNER_SECRET`, update `RUNNER_DOMAIN=runner2.syncbay.app`).
3. Add a DNS A record in Cloudflare: `runner2.syncbay.app → <new-ip>` (DNS-only/grey).
4. Clone the repo and start Compose: `git clone https://github.com/H410M-H/syncbay /opt/syncbay && cd /opt/syncbay/deploy/alibaba-ecs && docker compose up -d`
5. Verify: `curl https://runner2.syncbay.app/health`

Runner 2 starts with no containers — it can only handle new deployments.

### Failover procedure

When runner 1 is unreachable:
1. In Cloudflare DNS, change the `runner.syncbay.app` A record to runner 2's IP.
2. Run: `printf '%s' "https://runner2.syncbay.app" | aws amplifygen3 var set RUNNER_URL --secret --app syncbay --env production --profile admin --region us-east-1`
3. Redeploy the control plane: `aws amplifygen3 deploy --app syncbay --env production --profile admin --region us-east-1`
4. Services on runner 1 will not come back automatically. The cron health monitor will redeploy them to runner 2 once the control plane is live (up to 15 min per service).

### Automated detection (optional, requires Cloudflare API token)

Use Cloudflare Health Checks (free on Pro plan) against `https://runner.syncbay.app/health`. On failure, trigger a Cloudflare Worker or a Lambda (via EventBridge cron) to:
- Update the `runner.syncbay.app` DNS record to runner 2's IP.
- Call the Amplify API to set `RUNNER_URL` and trigger a deployment.

---

## Option B — Queue mode with 2+ runners (proper HA, ~2–5 min RTO)

This is the right long-term architecture. Multiple runners independently claim jobs from the DB; no single runner is in the data path for new deploys.

### Control-plane migration

1. Set `RUNNER_DRIVER=queue` in Amplify:
   ```
   printf '%s' "queue" | aws amplifygen3 var set RUNNER_DRIVER --app syncbay --env production --profile admin --region us-east-1
   ```
2. Keep `RUNNER_URL` set — it is still used by health checks and proxied traffic (stop/restart/logs/metrics for existing deployments).
3. Redeploy the control plane.

### Runner configuration (both instances)

Add to each runner's `.env`:
```
RUNNER_QUEUE_MODE=pull
RUNNER_ID=runner-1          # unique per instance
SYNCBAY_API_URL=https://syncbay.app
RUNNER_POLL_INTERVAL_MS=5000
```

Restart Compose on both runners: `docker compose up -d runner`

### Existing services

Existing ACTIVE services live on runner 1 at specific host ports. Queue mode does not move them automatically.

- For non-critical services: wait for the next redeploy or use the dashboard to trigger a redeploy. The new runner that claims the job will own the new deployment.
- For databases (managed Postgres/Redis on runner 1): these cannot be migrated without a data backup/restore. They stay on runner 1 until manually moved (see `docs/operations/aws-migration.md` for the data rehearsal steps).

### DNS for Cloudflare Tunnel ingress

Each runner runs `cloudflared` with its own tunnel token (or shares one tunnel with per-service ingress rules). Customer traffic goes via CF Tunnel directly to the runner that owns the service — not through `runner.syncbay.app`.

The `RUNNER_URL` only carries control-plane webhook calls (builds, stop, restart, logs). Two runners behind one DNS name causes misdirected stop/logs calls. Options:
- Keep `runner.syncbay.app` pointing at runner 1 for webhook/proxy calls; runner 2 is queue-only.
- Or add per-runner URLs (`RUNNER_1_URL`, `RUNNER_2_URL`) and route webhook calls to the runner that owns a deployment — requires a small code change in `runner-driver.ts` to look up `Deployment.runnerUrl`.

The per-runner URL approach is tracked as a future work item. For now, the simplest queue setup is:
- Runner 1 stays at `runner.syncbay.app` (webhook + queue).
- Runner 2 is queue-only (`RUNNER_QUEUE_MODE=pull`, no `RUNNER_URL` entry in the control plane).

---

## Recommendation

**Short term (this week):** Option A, standby runner.

- Spin up runner 2 now. It costs the same as runner 1 but stays idle until needed.
- Keep the runbook above on hand. Failover is ~5 steps from a phone.
- No code change required.

**Medium term (next sprint):** Option B, queue mode.

- Migrate once the per-runner URL routing patch is merged so stop/restart/logs always hit the right host.
- After migration, runner 1 and runner 2 share load for new deploys. Existing services on runner 1 get redeployed naturally as they are updated.

---

## SCP constraints reminder

- ALB, ACM, SSM, EC2 Instance Connect: **blocked** — cannot be used for runner infrastructure in us-east-1.
- EC2 launch, security groups: **allowed** — provision runner 2 via AWS CLI or console.
- SSH: use the `syncbay-runner` key pair (the key pair for runner 1 is `syncbay-runner`; the `.pem` in `~/.ssh/syncbay_ecs.pem` does not match — regenerate or add a new key pair before launching runner 2).
