# Load balancing (multi-runner)

Syncbay runs on one runner by default and needs no new host to keep working.
When a second runner host exists, load balancing is configuration, not a
migration:

```bash
# Legacy single runner (unchanged)
RUNNER_URL=https://runner.syncbay.app

# Pool: id@url entries, comma separated. Optional relative weights.
RUNNER_URLS=eu-1@https://runner-eu.example.com,us-1@https://runner-us.example.com
RUNNER_POOL_WEIGHTS=2,1
RUNNER_DISPATCH_CONCURRENCY=4   # max concurrent dispatches from one control-plane instance
RUNNER_DISPATCH_QUEUE_MAX=32    # bounded FIFO beyond that; overflow fails fast
```

All runners share `RUNNER_SECRET`. Each runner should set a stable
`RUNNER_ID` matching its pool id.

## How scheduling works

- **Registry** — push-mode nodes come from `RUNNER_URLS`; pull-mode nodes
  heartbeat into the `runner_nodes` table on every claim poll
  (`load1`, free RAM, active jobs, version).
- **Health** — every node's `/health` is probed in parallel. Headline
  platform health is the least-loaded eligible node; per-node detail is
  exposed as `runners[]`. One dead host no longer marks the platform offline.
- **Least-load score** — CPU load/core, RAM pressure, swap pressure,
  active/waiting build jobs and probe latency, divided by node weight.
  Offline, outdated, or critically-low-memory (<64 MiB free) nodes are
  ineligible.
- **Failover** — a refused/unreachable dispatch retries on the next ranked
  runner. Dispatch is idempotent per `jobId` on the runner, so a lost
  response cannot double-build. Auth failures are pool-wide and do not
  fail over. Repeated failures open a per-node circuit breaker (30 s).
- **Queue** — dispatches pass a bounded admission queue instead of
  stampeding a saturated host. Pull-mode claim admission defers a saturated
  node (load ≥ 4 or <128 MiB free) when a healthier peer heartbeated within
  30 s; a lone runner never defers, so nothing starves.
- **Tenant routing / affinity** — a container exists only on the host that
  built it, so the deployment records `runnerId`/`runnerUrl` and the edge
  routes that tenant's traffic — including its own `/api/*` — to that
  runner's port space, never blindly to the legacy `RUNNER_URL`. When a
  hostname has several healthy replica upstreams, the edge picks by weight
  with a host+path hash so a page and its API calls stay on one replica.

## Limits

This balances *placement and dispatch* across existing runners; it does not
provision hosts, replicate tenant containers, or move a running container
between hosts. A tenant whose runner dies needs a redeploy, which the
scheduler will place on a surviving node.

## Serving deploys under increased load

- **Admission / backpressure** — `RUNNER_ADMISSION=strict` makes the
  deployments API answer `429 + Retry-After` before creating a row when all
  runners are offline/saturated or the dispatch queue is full. Default keeps
  durable queueing. Critical work still queues at the head.
- **Queue priority** — prebuilt (no build) > production > preview, in both
  the in-process dispatch queue (with aging, so previews cannot starve) and
  the durable pull queue (`deployment_jobs.priority`, claimed
  `ORDER BY priority DESC, createdAt`).
- **Build/runtime isolation** — build memory cap is at most half of free RAM
  (`buildMemoryCapMb`), runtime cap at most 60% of host RAM; a saturated
  host defers builds while tenant traffic and `/health` keep serving.
- **Separate health** — runner `/health/live` (daemon alive, ignore build
  load), `/health/ready` (can accept a build; 503 + Retry-After when
  saturated), `/health` (full detail). Pool health probes are cached 3 s.
- **Caching** — content-hashed `/_next/static/*` is immutable-cached at the
  edge; route registry L1/L2 and build layer cache already existed;
  prebuilt image/tarball deploys skip building entirely and get priority.
- **Replicas** — `Service.replicas` (default 1, max 8) with `planReplicas`
  spreading placements across eligible runners and weighted edge selection
  across healthy replica upstreams. Degraded placement is reported, not faked.

## Replica execution + monitoring (1.11.7)

`planReplicas` placement is now executed for prebuilt services: the runner
launches identical containers from the same digest/checksum artifact on the
hosting runner, health-probes each replica (a failed replica is dropped
degraded, the primary still promotes; volume services stay single-instance),
and reports extra ports as `replicaPorts`, stored on the deployment and
populated as weighted edge upstreams. The admin overview carries
`runner.monitoring` (per-node health/score/breaker + dispatch-queue snapshot:
active/waiting/enqueued/completed/rejected/avg+max wait/oldest waiting).
