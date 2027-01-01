# Runner direct ingress (tenant traffic bypassing Vercel)

Tenant DNS can point straight at the runner EC2 host: Caddy terminates TLS
(on-demand, ask-gated by the daemon) and the daemon routes exact Host →
live app port from its ingress table. This removes the Vercel edge rewrite
(and its Fast Origin Transfer metering) from the tenant data path. The
signed `x-target-port` path through Vercel is unchanged and dual-runs.

## Pieces

- `runner/src/host-ingress.ts` — host classification, route table, snapshot
  validation, rate floor, header-strip list.
- `runner/src/index.ts` — `handleDirectIngress`, `POST /api/ingress/routes`
  (signed full-table snapshot), `GET /internal/tls-ask` (loopback only),
  table persistence in `$RUNNER_STATE_DIR/ingress-routes.json`.
- `src/lib/tunnel/tunnel-sync.ts` — `pushRunnerIngressSnapshot`, riding the
  existing `requestTunnelReload` triggers/debounce.
- `deploy/aws/ec2/Caddyfile.ingress.example` — catch-all on-demand TLS site.
- `deploy/aws/ec2/deploy.sh` — automatic Caddyfile management (below).
- Caddy image is pinned (`caddy:2.11` in compose + `CADDY_IMAGE` in
  deploy.sh). Floating `caddy:2` crossed a release that removed the
  `on_demand_tls` `interval`/`burst` subdirectives; stock 2.11 rejects
  them at validate time (2027-01-02 incident: manual ingress install
  failed validate, tenants 502 until the backup was restored by hand).
  Never re-add `interval`/`burst`; the ask gate is the issuance bound.
  Bump the pin deliberately, in both places, in one PR.

## Automatic validate / rollback (deploy.sh)

The live `Caddyfile` is managed state. Every deploy:

1. Backs up the live Caddyfile to
   `/var/lib/syncbay-runner/Caddyfile.pre-deploy.bak` (the one dirty
   file deploy tolerates; anything else dirty still refuses).
2. Picks the candidate from env: ingress example when
   `RUNNER_HOST_INGRESS=on`, tracked Caddyfile otherwise.
3. Validates the candidate with the pinned image **before** swapping
   anything. On failure it restores the backup, restarts Caddy on it,
   re-verifies runner + Caddy HTTPS health, and exits non-zero — the
   old stack keeps serving.
4. After the swap it verifies runner health and Caddy serving the
   runner domain on loopback; if either fails it auto-restores the
   previous Caddyfile, restarts Caddy, re-verifies, exits non-zero.

No manual `cp Caddyfile.ingress.example Caddyfile`, no hand restore.

Caddy is **force-recreated** on every swap/rollback/restore, and health
requires the running config (admin API `127.0.0.1:2019/config/`) to show
`"on_demand":true` when ingress is on. The Caddyfile is a single-file
bind mount; swapping it via `mv` creates a new inode the old container
never sees, so plain `compose up -d`/restart left the pre-ingress
runner-only config running on 2027-01-02: file validated, runner health
green, ask endpoint allowed, DNS live — yet tenant SNI got
`ERR_SSL_PROTOCOL_ERROR` with no ACME attempt or cert. The catch-all
address is the canonical `https://` with the ACME email on its `tls`
directive, not bare `:443`.

## Enable (operator, approved steps only)

1. Runner env: `RUNNER_HOST_INGRESS=on` (default off), deploy via SSM
   (`deploy/aws/ec2/deploy.sh`) — it validates and installs the ingress
   Caddyfile automatically, with rollback on failure.
2. Control plane env: `RUNNER_INGRESS_PUSH=on`; trigger a reload and check
   `GET https://runner.syncbay.app/health` → `ingress.routes`.
3. Verify a tenant host via `curl --resolve <host>:443:<EIP> https://<host>/`
   including subroutes before touching DNS.
4. DNS: `ingress.syncbay.app` A → EIP; `*.syncbay.app` A → EIP (explicit
   records win — inventory first, TTL 60); custom subdomains CNAME →
   `ingress.syncbay.app`; custom apex A → EIP. Pre-warm certificates.

Ingress rollback is DNS-only plus `RUNNER_HOST_INGRESS=off` and a
redeploy (deploy.sh reinstalls the standard Caddyfile automatically);
the Vercel path is never modified. Known parity gaps
vs the Vercel edge: per-service WAF rules (fixed rate floor only), canary,
geo headers, wake splash, linked-bucket image fallback, CDN caching.
Per-host Let's Encrypt issuance counts against the 50 certs/registered
domain/week limit — count ACTIVE platform hostnames before flipping the
wildcard; a DNS-01 wildcard cert is the scale-out path.

## Auto-heal

Ingress health is covered by the built-in watchdog
(`deploy/aws/ec2/watchdog.sh`, systemd timer every 60s, installed by
`deploy.sh`): it validates the live Caddyfile, restores the known-good
backup/candidate for the configured ingress mode if invalid, restarts
or recreates the unhealthy service, rolls back the runner image as a
last rung, and alerts only if the ladder is exhausted. See
`deploy/aws/ec2/README.md` § Auto-heal watchdog.
