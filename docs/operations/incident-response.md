# Incident Response & Recovery

Truthful operating procedure for the current architecture: Vercel control
plane, RDS control DB, one EC2 runner (t3a.medium) with load-balancing /
replica support in code, R2 object storage. No second runner host is
provisioned yet — runner redundancy is code-ready (RUNNER_URLS pool,
least-load scheduling, circuit breaker, prebuilt replicas) and activates
when a second host is approved and added. Do not claim HA until then.

## Detection
- Public status: /status (measured signals: control DB, runner, app probes,
  ingress, managed DB health + weekly-backup age, scheduler tick + overdue
  cron jobs, Vercel status feed). Unknown never renders green.
- External status: syncbay.instatus.com (interim, manual incident posts).
- Runner health: runner.syncbay.app/health (version, load, RAM, activeJobs).

## Triage (first 10 minutes)
1. Check /status and runner /health. Note version, load, free RAM, activeJobs.
2. Classify: control plane (Vercel/RDS), runner host, ingress/tunnel,
   managed DB, scheduler, edge/DNS (Vercel feed), or a single tenant app.
3. Post/Update the external status page for platform-wide impact. Tenant-only
   failures are support cases, not platform incidents.
4. Preserve evidence: deployment IDs, runner version, timestamps (PKT + UTC),
   exact error text. Never paste secrets into tickets or chat.

## Recovery paths
- Runner wedged/OOM: SSM to host, check `docker ps`, free RAM, activeJobs.
  Restart runner container; registry persistence (1.11.8+) re-adopts
  containers and rebuilds routes. Verify /health sustained, then tenant roots.
- Runner update: `bash deploy/aws/ec2/deploy.sh` via SSM only when
  activeJobs=0 and git tree clean; rollback tag `syncbay-runner:rollback`.
- Tenant FAILED after retries: edge resolver serves the live ACTIVE version
  beyond the failed-retry window (1.11.9+); redeploy once runner is stable.
- Managed DB: weekly pg_dump backups to R2 (Sunday 02:00 UTC sweep),
  object-verified (HEAD) before COMPLETED. Restore via presigned ingress /
  Query Studio route; verify table counts before declaring recovery.
- Scheduler stall: stale app probes on /status = tick unverified. Check
  EventBridge schedules for /api/cron/tick (1m) and /api/cron/sweep (15m).

## Backup restore test (quarterly, operator)
1. Pick the newest COMPLETED DatabaseBackup; confirm R2 object HEAD + size.
2. Restore into a throwaway database (never over production).
3. Verify schema table count and spot counts (products/users/orders or
   equivalent) against source aggregates.
4. Record date, backup age, counts, duration in the ops log. A backup that
   has never been restore-tested is a hope, not a recovery plan.

## Communication
- Update external status at detection, mitigation, and resolution.
- Post-incident: timeline, root cause, fix PR, verification evidence, and
  the gap that remains (costed if it needs new spend; owner approves spend).
