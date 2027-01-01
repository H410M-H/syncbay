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

## Enable (operator, approved steps only)

1. Runner env: `RUNNER_HOST_INGRESS=on` (default off), deploy via SSM
   (`deploy/aws/ec2/deploy.sh`), install the ingress Caddyfile after
   `caddy validate`, reload Caddy.
2. Control plane env: `RUNNER_INGRESS_PUSH=on`; trigger a reload and check
   `GET https://runner.syncbay.app/health` → `ingress.routes`.
3. Verify a tenant host via `curl --resolve <host>:443:<EIP> https://<host>/`
   including subroutes before touching DNS.
4. DNS: `ingress.syncbay.app` A → EIP; `*.syncbay.app` A → EIP (explicit
   records win — inventory first, TTL 60); custom subdomains CNAME →
   `ingress.syncbay.app`; custom apex A → EIP. Pre-warm certificates.

Rollback is DNS-only; the Vercel path is never modified. Known parity gaps
vs the Vercel edge: per-service WAF rules (fixed rate floor only), canary,
geo headers, wake splash, linked-bucket image fallback, CDN caching.
Per-host Let's Encrypt issuance counts against the 50 certs/registered
domain/week limit — count ACTIVE platform hostnames before flipping the
wildcard; a DNS-01 wildcard cert is the scale-out path.
