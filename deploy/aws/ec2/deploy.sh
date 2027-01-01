#!/bin/bash
# Idempotent runner deploy/update on the EC2 host. Run over SSM:
#   bash deploy/aws/ec2/deploy.sh
#
# Automatic Caddy handling (2027-01-02 ingress incident): the live
# Caddyfile is managed state, not a manual copy step.
#   - RUNNER_HOST_INGRESS=on  -> candidate is Caddyfile.ingress.example
#   - otherwise               -> candidate is the tracked Caddyfile
# The candidate is validated with the exact pinned Caddy image BEFORE
# anything is swapped. On validate failure, or if Caddy/runner health
# does not come back after the swap, the previous Caddyfile is restored
# automatically, Caddy is restarted on it, health is re-verified, and
# the deploy exits non-zero. A bad Caddyfile must never leave tenants
# on a 502 while an operator restores a backup by hand.
set -euo pipefail
cd "$(dirname "$0")/../../.."

ENV_FILE="${SYNCBAY_RUNNER_ENV:-/etc/syncbay/runner.env}"
COMPOSE_FILE=deploy/aws/ec2/docker-compose.yml
CADDYFILE=deploy/aws/ec2/Caddyfile
INGRESS_CADDYFILE=deploy/aws/ec2/Caddyfile.ingress.example
# Keep in sync with the caddy image in docker-compose.yml.
CADDY_IMAGE=caddy:2.11
STATE_DIR="${SYNCBAY_STATE_DIR:-/var/lib/syncbay-runner}"
mkdir -p "$STATE_DIR" 2>/dev/null || STATE_DIR=/tmp
CADDYFILE_BACKUP="$STATE_DIR/Caddyfile.pre-deploy.bak"

# Hold the deploy lock for the whole run: the auto-heal watchdog
# (watchdog.sh, systemd timer) skips its tick while this is held, so
# it never fights a deploy that is already validating/rolling back.
exec 8>"$STATE_DIR/deploy.lock"
flock 8

# Install/refresh the built-in auto-heal watchdog timer. Best effort:
# a host without systemd still deploys; the watchdog then simply is
# not scheduled and this prints why.
install_watchdog() {
  command -v systemctl >/dev/null 2>&1 || { echo "systemctl not found; watchdog timer not installed" >&2; return 0; }
  sed "s|@SYNCBAY_DIR@|$PWD|g" deploy/aws/ec2/syncbay-watchdog.service \
    > /etc/systemd/system/syncbay-watchdog.service 2>/dev/null || {
      echo "could not write watchdog unit (need root); timer not installed" >&2; return 0; }
  cp deploy/aws/ec2/syncbay-watchdog.timer /etc/systemd/system/syncbay-watchdog.timer || return 0
  systemctl daemon-reload >/dev/null 2>&1 || true
  systemctl enable --now syncbay-watchdog.timer >/dev/null 2>&1 \
    && echo "Auto-heal watchdog timer installed (every 60s)" \
    || echo "watchdog timer enable failed; check systemctl status syncbay-watchdog.timer" >&2
}

test -f "$ENV_FILE" || { echo "Missing $ENV_FILE"; exit 1; }
grep -q '^RUNNER_SECRET=' "$ENV_FILE" || { echo "RUNNER_SECRET missing in $ENV_FILE"; exit 1; }

env_value() {
  sed -n "s/^$1=//p" "$ENV_FILE" | tail -n 1
}

# Refuse to swap the runner while builds are in flight. A runner that is not
# answering at all is a first install / already-down host: proceed.
check_active_jobs() {
  local health jobs
  health="$(curl -fsS --max-time 5 http://127.0.0.1:8080/health 2>/dev/null || true)"
  [ -z "$health" ] && return 0
  jobs="$(printf '%s' "$health" | sed -n 's/.*"activeJobs"[[:space:]]*:[[:space:]]*\([0-9][0-9]*\).*/\1/p')"
  if [ -n "$jobs" ] && [ "$jobs" -gt 0 ]; then
    echo "Runner has $jobs active job(s); refusing to update mid-build. Re-run when idle." >&2
    exit 1
  fi
}
check_active_jobs

# The live Caddyfile may differ from git because a previous deploy (or a
# manual ingress install) put the ingress variant there. That one file
# is managed: back it up, restore the tracked copy so pull can proceed,
# and let install_caddyfile() below put the right variant back. Any
# other dirty file still fails hard instead of building stale code.
if [ -f "$CADDYFILE" ]; then
  cp "$CADDYFILE" "$CADDYFILE_BACKUP"
fi
dirty="$(git status --porcelain -- . ":(exclude)$CADDYFILE")"
if [ -n "$dirty" ]; then
  echo "Working tree is dirty; refusing to update. Inspect with: git status" >&2
  echo "$dirty" >&2
  exit 1
fi
git checkout -- "$CADDYFILE" 2>/dev/null || true
git pull --ff-only
echo "Updating runner from $(git rev-parse --short HEAD)"
install_watchdog

# Validate a candidate Caddyfile with the pinned stock image, exactly as
# it will run (same env file for {$RUNNER_DOMAIN}/{$RUNNER_TLS}).
validate_caddyfile() {
  local candidate="$1"
  docker run --rm \
    -v "$PWD/$candidate:/etc/caddy/Caddyfile:ro" \
    --env-file "$ENV_FILE" \
    "$CADDY_IMAGE" \
    caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
}

# Restore the pre-deploy Caddyfile and restart Caddy on it. Best effort:
# health verification by the caller decides the final exit.
rollback_caddyfile() {
  echo "Rolling back Caddyfile to pre-deploy backup ($CADDYFILE_BACKUP)" >&2
  if [ -f "$CADDYFILE_BACKUP" ]; then
    cp "$CADDYFILE_BACKUP" "$CADDYFILE"
  else
    git checkout -- "$CADDYFILE" || true
  fi
  # Force-recreate, not plain up/restart: Caddyfile is a single-file bind
  # mount and install/rollback replace it via mv (new inode), so the old
  # container keeps serving the previous file (2027-01-02: ingress file
  # on disk, runner-only config running, no on-demand ACME at all).
  docker compose -f "$COMPOSE_FILE" up -d --no-build --force-recreate caddy || true
}

wait_runner_healthy() {
  local i
  for i in $(seq 1 30); do
    if curl -fsS --max-time 5 http://127.0.0.1:8080/health >/dev/null 2>&1; then
      return 0
    fi
    sleep 2
  done
  return 1
}

# Caddy is healthy when it serves the runner domain over HTTPS on
# loopback (cert may be the existing one; -k because SNI is local).
# When ingress is on, the RUNNING config must also show on-demand TLS:
# runner-domain health alone passed on 2027-01-02 while the running
# process still held the pre-ingress file (single-file bind-mount inode)
# and tenant SNI got ERR_SSL_PROTOCOL_ERROR with no ACME attempt.
caddy_ingress_loaded() {
  [ "$(env_value RUNNER_HOST_INGRESS)" = "on" ] || return 0
  curl -fsS --max-time 5 http://127.0.0.1:2019/config/ 2>/dev/null \
    | grep -q '"on_demand":true'
}
wait_caddy_healthy() {
  local domain i
  domain="$(env_value RUNNER_DOMAIN)"
  [ -n "$domain" ] || domain=runner.syncbay.app
  for i in $(seq 1 15); do
    if curl -fsSk --max-time 5 --resolve "$domain:443:127.0.0.1" \
        "https://$domain/health" >/dev/null 2>&1 && caddy_ingress_loaded; then
      return 0
    fi
    sleep 2
  done
  return 1
}

# Pick, validate and install the Caddyfile for the configured mode.
# Runs BEFORE the runner swap: on validate failure nothing has changed
# except the restored backup, and the old stack keeps serving.
install_caddyfile() {
  local candidate="$CADDYFILE"
  if [ "$(env_value RUNNER_HOST_INGRESS)" = "on" ]; then
    candidate="$INGRESS_CADDYFILE"
    echo "RUNNER_HOST_INGRESS=on: ingress Caddyfile candidate"
  else
    echo "RUNNER_HOST_INGRESS off: standard Caddyfile candidate"
  fi
  if ! validate_caddyfile "$candidate"; then
    echo "Caddyfile validate FAILED for $candidate with $CADDY_IMAGE; not swapping." >&2
    rollback_caddyfile
    if wait_runner_healthy && wait_caddy_healthy; then
      echo "Previous Caddyfile restored and health verified; fix the candidate and re-run." >&2
    else
      echo "WARNING: health not verified after Caddyfile rollback; inspect caddy/runner logs." >&2
    fi
    exit 1
  fi
  echo "Caddyfile validate OK ($candidate, $CADDY_IMAGE)"
  if [ "$candidate" != "$CADDYFILE" ]; then
    cp "$candidate" "$CADDYFILE.tmp" && mv "$CADDYFILE.tmp" "$CADDYFILE"
  fi
}
install_caddyfile

# Rollback handle: compose overwrites syncbay-runner:latest on build.
if docker image inspect syncbay-runner:latest >/dev/null 2>&1; then
  docker tag syncbay-runner:latest syncbay-runner:rollback
  echo "Previous image tagged syncbay-runner:rollback"
fi

# BuildKit local cache export needs a docker-container builder (docker driver rejects
# --cache-to). Create it idempotently; the runner also ensures it at build time and
# falls back to the docker driver if creation is not possible on this host.
if docker buildx inspect syncbay-builder >/dev/null 2>&1; then
  docker buildx inspect syncbay-builder | grep -q 'Driver:.*docker-container' || {
    docker buildx rm syncbay-builder || true
    docker buildx create --name syncbay-builder --driver docker-container --driver-opt network=host || true
  }
else
  docker buildx create --name syncbay-builder --driver docker-container --driver-opt network=host || true
fi
docker buildx inspect --bootstrap syncbay-builder >/dev/null 2>&1 || true
# Re-enable local cache if the earlier workaround disabled it.
sed -i '/^RUNNER_BUILDX_CACHE=false$/d' "$ENV_FILE" || true

# Build while the old runner keeps serving, re-check idleness, then swap.
docker compose -f "$COMPOSE_FILE" build runner
check_active_jobs
docker compose -f "$COMPOSE_FILE" up -d --no-build
# Always recreate Caddy after a possible Caddyfile swap: compose sees no
# service-config change when only the bind-mounted file changed (new
# inode via mv), so plain `up -d` leaves the old config running.
docker compose -f "$COMPOSE_FILE" up -d --no-build --force-recreate caddy

if wait_runner_healthy && wait_caddy_healthy; then
  curl -fsS http://127.0.0.1:8080/health && echo
  echo "Runner + Caddy healthy"
  exit 0
fi

echo "Runner/Caddy did not become healthy; auto-rolling back Caddyfile." >&2
docker compose -f "$COMPOSE_FILE" logs --tail 50 runner caddy >&2 || true
rollback_caddyfile
if wait_runner_healthy && wait_caddy_healthy; then
  echo "Health restored on previous Caddyfile. Runner image rollback if needed:" >&2
  echo "  docker tag syncbay-runner:rollback syncbay-runner:latest && docker compose -f $COMPOSE_FILE up -d --no-build" >&2
else
  echo "WARNING: health still not verified after rollback; inspect logs above." >&2
fi
exit 1
