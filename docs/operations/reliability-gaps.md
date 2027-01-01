# Reliability: what is green, what is not (2026-12-31)

## Measured now (/status, no invented uptime)
Control DB ping, runner health, app-health probe freshness/failures,
ingress tunnel state, managed-DB health recency + weekly-backup age,
scheduler tick freshness + overdue cron jobs, Vercel edge status feed.
Unknown/unreachable signals render Unknown, never green.

## Implemented in code
- Load balancing across a runner pool (RUNNER_URLS, least-load, queue,
  circuit breaker, failover dispatch) — needs a 2nd host to be redundancy.
- Prebuilt replicas (1-8) with weighted edge upstreams.
- Registry persistence across runner restart/resize; host-scoped tenant
  cache isolation; streaming tarball deploys (no daemon OOM).
- Weekly managed-DB backups to R2, object-verified before COMPLETED.

## Remaining gaps (owner decisions / spend)
1. Second runner host for real failover (code ready; host cost = owner call).
2. Independent external monitoring with recorded probe history before any
   uptime % is published (Instatus interim page is manual).
3. Quarterly backup restore test execution + ops log (procedure documented).
4. DNS cutover for tenant custom domains remains owner-approved per domain.

## Update 2027-01-01 — unknown custom domains answer 404
A non-control-plane host with no verified Domain route now returns
`404 x-syncbay-edge: unknown-service` (no-store) instead of passing through
to the Syncbay landing page. The old pass-through masked a broken tenant
claim (executivemochi.pk served the control-plane homepage with HTTP 200
while the store was unreachable). Control-plane hosts (syncbay.app, www,
cname, *.vercel.app, localhost, deployment URLs) are unaffected. A tenant
custom domain is only "live" when its own title/content and subroutes
(e.g. /shop) verify — a bare 200 is not serving.
