# Syncbay runner on a single EC2 free-tier instance

Control plane stays on Vercel (`www.syncbay.app`, RDS Postgres). This kit runs
only the data-plane runner daemon + Caddy on one EC2 instance in the
SYNCBAY TECHNOLOGIES account (…6948), `us-east-1`.

```text
Vercel control plane ──HTTPS+HMAC──▶ runner.syncbay.app (Caddy :443) ──▶ runner daemon 127.0.0.1:8080
Visitor ──▶ <service>.syncbay.app (Vercel edge) ──signed x-target-port──▶ RUNNER_URL ──▶ app container host port
```

App traffic must go through the Vercel edge: the runner proxies only requests
carrying a signed `x-target-port`/`x-syncbay-proxy-auth` for a live app port.
Pointing `*.syncbay.app` DNS straight at Caddy does **not** route apps (the
runner answers 404 `unknown_target`); wildcard service domains belong on the
Vercel `syncbay` project, and only `runner.syncbay.app` points at the EC2
Elastic IP.

## Instance (free tier)

- AMI: Amazon Linux 2023 or Ubuntu 24.04, `t3.micro`/`t4g.micro` (free-tier
  eligible; check the console badge — eligibility is account-age dependent).
- Storage: 30 GB gp3 max free-tier EBS; encrypted. Docker images + customer
  volumes share this disk — enable the build-cache prune timer
  (`deploy/systemd/`) and watch `docker system df`.
- Swap: 4 GiB swapfile (`deploy/systemd/host-resources.sh`) and
  `RUNNER_MAX_CONCURRENT_BUILDS=1`; 1 GiB RAM builds will OOM without it.
- Elastic IP attached (free while attached to a running instance).
- IAM role: SSM Session Manager only (`AmazonSSMManagedInstanceCore`); no
  access keys on the host, no SSH key pair needed. IMDSv2 required.

## Security group `syncbay-runner-sg`

| Port | Source | Why |
|---|---|---|
| 443/tcp | 0.0.0.0/0 | Caddy HTTPS for `runner.syncbay.app` (HMAC + signed proxy auth inside) |
| 80/tcp | 0.0.0.0/0 | Let's Encrypt HTTP-01 + redirect to HTTPS |
| 22/tcp | — closed — | Use SSM Session Manager |
| 8080, 10000-60000, 54320-54399 | — closed — | Daemon/app/DB ports are host-local only |

## TLS / wildcard strategy

- `runner.syncbay.app`: Caddy automatic HTTPS (HTTP-01) — see `Caddyfile`.
- `*.syncbay.app`: terminated at the Vercel edge (wildcard domain on the
  `syncbay` project); the edge signs and forwards to `RUNNER_URL`. No wildcard
  certificate is needed on EC2. A true `*.syncbay.app` cert on Caddy would
  require a DNS-01 plugin build + DNS API token and still would not route
  apps, so it is deliberately not used.

## Deploy

1. Launch the instance with `user-data.sh` (installs Docker + Compose, clones
   the repo to `/opt/syncbay`, creates `/etc/syncbay/runner.env` placeholder).
2. Via SSM Session Manager, fill `/etc/syncbay/runner.env` from
   `runner.env.example` (generate `RUNNER_SECRET` with `openssl rand -hex 32`;
   never paste it into chat/Git). `chmod 600`.
3. `bash deploy/aws/ec2/deploy.sh` — validates the Caddyfile for the
   configured mode (`RUNNER_HOST_INGRESS=on` → ingress variant) with the
   pinned `caddy:2.11` image before swapping anything, builds the runner
   image, starts runner + Caddy via Compose, and verifies runner +
   Caddy HTTPS health. On validate/health failure it automatically
   restores the previous Caddyfile
   (`/var/lib/syncbay-runner/Caddyfile.pre-deploy.bak`), restarts Caddy
   on it, re-verifies health and exits non-zero. Never copy a Caddyfile
   over the live one by hand.
4. DNS (Vercel DNS for `syncbay.app`): `A runner → <Elastic IP>` TTL 60.
   Do not touch apex/www/MX/SPF. Verify `https://runner.syncbay.app/health`.
5. Vercel `syncbay` Production env: `RUNNER_URL=https://runner.syncbay.app`,
   `RUNNER_SECRET=<same value>`, `RUNNER_DRIVER=webhook`,
   `RUNNER_FALLBACK_LOCAL=false`. Redeploy, then deploy a test service and
   open its `<service>.syncbay.app` URL.

## Health / operations

- `curl -fsS https://runner.syncbay.app/health` — daemon version/toolchain.
- `docker compose -f deploy/aws/ec2/docker-compose.yml ps|logs -f`
- Restart: `deploy.sh` is idempotent; reboot survival via Docker
  `restart: unless-stopped` + `systemctl enable docker`.
- Back up the `runner-state` volume / EBS snapshots before host changes;
  customer DBs/volumes live on this single host (no HA — accepted free-tier
  trade-off; ECS-on-EC2 remains the scale-out path in `../runner/README.md`).

## Auto-heal watchdog (built-in, fixes it every time)

`deploy.sh` installs `syncbay-watchdog.timer` (every 60s, also 2 min
after boot). Each tick (`watchdog.sh`) probes runner health
(`127.0.0.1:8080/health`) and Caddy HTTPS health, and **heals before
it alerts**:

1. Skips while a deploy holds the deploy lock — it never fights
   `deploy.sh`'s own validate/rollback.
2. After 2 consecutive unhealthy ticks: restores a known-good
   Caddyfile if the live one is invalid (pre-deploy backup first),
   restarts only the unhealthy service (never the runner mid-build),
   then force-recreates, then rolls back the runner image
   (`syncbay-runner:rollback`) — one rung per tick, max 3 attempts
   per 30 min, health re-verified after each rung.
3. **Alerts only if unrecoverable**: one webhook POST to
   `SYNCBAY_WATCHDOG_ALERT_WEBHOOK` in `/etc/syncbay/runner.env`
   (optional; journal always via `logger -t syncbay-watchdog`),
   rate-limited to 1/hour, plus a recovered notice after an alert.
   Self-healed blips send no alert — the failure/recovered mail pair
   is replaced by silence when the fix worked.

Check it: `systemctl status syncbay-watchdog.timer`,
`journalctl -t syncbay-watchdog -n 50`. Tests:
`bash deploy/aws/ec2/watchdog.test.sh` (stubbed, no Docker/network).
