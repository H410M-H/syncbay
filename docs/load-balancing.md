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
  stampeding a saturated host. Prebuilt dispatches (no on-host build) get
  priority over queued source builds; FIFO within a priority. Pull-mode claim admission defers a saturated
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
provision hosts or move a running container between hosts.

## Prebuilt replicas, queue priority, monitoring

- **Replicas** — a `prebuilt-image` / `prebuilt-tarball` service may set
  `replicas` (1–5, service create/update). The runner launches that many
  identical containers from the same digest/checksum artifact on the hosting
  runner, health-probes each, and reports extra ports as `replicaPorts`;
  the edge balances across primary + replica upstreams. A replica that
  fails its probe is dropped (degraded, primary still promotes). Services
  with volumes and source builds stay single-instance.
- **Monitoring** — the admin overview carries `runner.monitoring`: per-node
  online/eligible/score/version/RAM/load, circuit-breaker state, and the
  dispatch queue snapshot (active/waiting, enqueued/completed/rejected,
  average/max wait, oldest waiting age). Counters are per control-plane
  process, like the breaker. A tenant whose runner dies needs a redeploy, which the
scheduler will place on a surviving node.
