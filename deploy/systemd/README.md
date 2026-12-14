# Runner host recovery

These are **operator-run host changes**, not control-plane (Amplify) configuration. Do not install
them in CI. Choose **one** runner installation: the existing Docker Compose +
Caddy kit, or the native systemd + Cloudflare Tunnel option below. Do not run
both against port 8080. Take backups before changing an existing host.

## Swap and safe cleanup (either installation)

From the checkout, run as root:

```sh
bash deploy/systemd/host-resources.sh
swapon --show
systemctl list-timers syncbay-build-cache-prune.timer
docker system df
```

If total active swap is below 4 GiB, the script adds a dedicated 4 GiB file,
leaving existing swap untouched (no risky live `swapoff`). It requires 6 GiB free
and refuses to overwrite an existing file. It persists the file in fstab and is
safe to rerun after success. Use a filesystem that supports swapfiles; if `swapon`
fails, inspect the file/filesystem before retrying. Swap mitigates spikes, not
unbounded memory use. Set `RUNNER_MAX_CONCURRENT_BUILDS=1` on small machines.

A persistent daily timer deletes only unused build cache older than 24 hours.
It never runs `docker system prune -af`: that removes stopped customer containers
(including databases) and unused rollback images. No volumes are pruned. Monitor
RAM, OOM events (`journalctl -k`), filesystem space and Docker usage; cleanup and
swap do not guarantee that builds cannot run out of resources.

## Native runner + external cloudflared under systemd

For a **new** host, place this checkout at `/opt/syncbay`. Prerequisites: systemd,
Docker enabled at boot, Node >=20 at `/usr/bin/node`, npm, git, curl, buildx,
Nixpacks and cloudflared >=2025.4.0 at `/usr/local/bin/cloudflared` (with `--token-file`
support). Install/verify the toolchain first. Adjust binary paths in the units
if your installation differs. These units run trusted host infrastructure with
Docker access; they are not a container isolation boundary.

```sh
cd /opt/syncbay/runner
npm ci
npm run build
docker buildx version
/usr/local/bin/cloudflared tunnel run --help  # verify --token-file support
sudo install -d -m 700 /etc/syncbay
sudoedit /etc/syncbay/runner.env
sudoedit /etc/syncbay/tunnel-token
sudo chmod 600 /etc/syncbay/runner.env /etc/syncbay/tunnel-token
```

In `runner.env`, explicitly set `TUNNEL_DRIVER=local` (EnvironmentFile values
override unit Environment defaults), and set `RUNNER_SECRET` to match the control plane, plus
`SYNCBAY_API_URL`, `RUNNER_DB_MODE=docker`, the desired DB host/port range, and
`RUNNER_MAX_CONCURRENT_BUILDS=1`. Follow `.env.example` for other runner settings;
use systemd EnvironmentFile syntax (`KEY=value`, no shell `export`). Put only the
tunnel token in `tunnel-token`. Do not paste either secret into chat, logs or Git.
Configure the remotely managed tunnel's runner hostname to forward to
`http://127.0.0.1:8080`. Preserve your existing app routes and signed proxy setup.
The runner uses `TUNNEL_DRIVER=local` here because systemd owns cloudflared;
its tunnel status is **not** the external connector's health. Verify both units.

Stop any old SSH/tmux runner or embedded connector, and disable its old startup
mechanism first. For an existing Compose host, **do not switch blindly**: its
Docker volumes hold state; migrate and verify that state before changing modes.
Review an existing `cloudflared.service` before replacing it.

```sh
cd /opt/syncbay
sudo install -m 644 deploy/systemd/syncbay-runner.service deploy/systemd/cloudflared.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now syncbay-runner cloudflared
systemctl is-active syncbay-runner cloudflared
curl -fsS http://127.0.0.1:8080/health
journalctl -u syncbay-runner -u cloudflared --since '-5 min'
```

Both services have `Restart=always`, `RestartSec=3`, and no start-rate lockout.
After a planned reboot verify both services, the public runner health URL, an
existing customer app, a fresh deployment and database connectivity. During a
maintenance window stop/kill each process and verify recovery. This is recovery,
not zero-downtime HA. This native installation does not use the Compose updater;
update/build the checkout deliberately and restart `syncbay-runner` when idle.

## Region and second-host limits

For new Alibaba ECS hosts outside mainland China, options include Singapore
`ap-southeast-1`, Dubai **`me-east-1`**, and Frankfurt `eu-central-1`.
`me-central-1` is Riyadh, not Dubai. Measure routing and latency from Pakistan
rather than promising a region fixes tunnel drops. Existing region, OOM logs and
tunnel disconnect reasons must be checked on the host; they are not inferred
from a 502. A region migration needs a new instance, backed-up state and a
verified cutover, not a configuration toggle.

**Do not attach a second independent runner to the same tunnel as app failover.**
Cloudflare replicas share ingress rules and do not steer by which host owns an
app. Syncbay routes currently target a host-local `assignedPort` through one
`RUNNER_URL`, and databases/volumes live on that host. A second host may have no
app at that port, or a different app. QueueRunnerDriver's atomic claims and
runner-targeted stop/restart jobs provide job distribution, not app/data
replication or runner-aware visitor routing. Do not enable multi-host production
traffic until runner identity is carried through routing, each replica can reach
the right app, and database/volume replication plus failover have been tested.
Use separate host identities/endpoints for that future design; sharing a tunnel
token alone is not sufficient.

References:
- https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/configure-tunnels/tunnel-availability/
- https://www.alibabacloud.com/help/en/ecs/user-guide/regions-and-zones
- https://developers.cloudflare.com/tunnel/reference/run-parameters/
