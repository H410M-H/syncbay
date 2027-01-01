#!/bin/bash
# Syncbay runner auto-heal watchdog. Installed as a systemd timer by
# deploy.sh (syncbay-watchdog.timer, every 60s). Purpose: the failure
# alert H saw for runner.syncbay.app must fix itself, not wait for an
# operator. Alerting is the last resort, not the first response.
#
# Each tick:
#   1. Skip while a deploy holds the deploy lock (never fight deploy.sh,
#      which already validates/rolls back the Caddyfile itself).
#   2. Probe runner health (127.0.0.1:8080/health) and Caddy HTTPS
#      health (runner domain via loopback). Healthy -> clear state,
#      send a recovered notice ONLY if an unrecoverable alert was sent.
#   3. Unhealthy for FAIL_THRESHOLD consecutive ticks -> heal ladder,
#      one rung per tick, bounded by MAX_ATTEMPTS per WINDOW:
#        a. Live Caddyfile invalid -> restore pre-deploy backup (or the
#           mode candidate), validate, restart Caddy.
#        b. Restart only the unhealthy service (never the runner while
#           it reports activeJobs > 0).
#        c. Force-recreate the unhealthy service(s).
#        d. Roll back the runner image (syncbay-runner:rollback) and
#           recreate runner + Caddy.
#   4. Still unhealthy after the ladder -> ONE alert (webhook from
#      SYNCBAY_WATCHDOG_ALERT_WEBHOOK in the env file, plus journal),
#      rate-limited by ALERT_COOLDOWN. No alert for self-healed blips.
#
# No secrets are logged; the webhook URL is never printed.
set -uo pipefail
cd "$(dirname "$0")/../../.." || exit 1

ENV_FILE="${SYNCBAY_RUNNER_ENV:-/etc/syncbay/runner.env}"
COMPOSE_FILE=deploy/aws/ec2/docker-compose.yml
CADDYFILE=deploy/aws/ec2/Caddyfile
INGRESS_CADDYFILE=deploy/aws/ec2/Caddyfile.ingress.example
CADDY_IMAGE=caddy:2.11
STATE_DIR="${SYNCBAY_STATE_DIR:-/var/lib/syncbay-runner}"
mkdir -p "$STATE_DIR" 2>/dev/null || STATE_DIR=/tmp
STATE_FILE="$STATE_DIR/watchdog.state"
CADDYFILE_BACKUP="$STATE_DIR/Caddyfile.pre-deploy.bak"

FAIL_THRESHOLD="${SYNCBAY_WATCHDOG_FAIL_THRESHOLD:-2}"
MAX_ATTEMPTS="${SYNCBAY_WATCHDOG_MAX_ATTEMPTS:-3}"
WINDOW="${SYNCBAY_WATCHDOG_WINDOW:-1800}"
ALERT_COOLDOWN="${SYNCBAY_WATCHDOG_ALERT_COOLDOWN:-3600}"
WAIT_TRIES="${SYNCBAY_WATCHDOG_WAIT_TRIES:-15}"
WAIT_SLEEP="${SYNCBAY_WATCHDOG_WAIT_SLEEP:-2}"
NOW="${SYNCBAY_WATCHDOG_NOW:-$(date +%s)}"

log() {
  echo "[watchdog] $*"
  command -v logger >/dev/null 2>&1 && logger -t syncbay-watchdog "$*" || true
}

env_value() {
  [ -f "$ENV_FILE" ] || return 0
  sed -n "s/^$1=//p" "$ENV_FILE" | tail -n 1
}

# --- single instance + never fight a deploy -------------------------------
exec 9>"$STATE_DIR/watchdog.lock"
flock -n 9 || { log "another watchdog tick is running; skipping"; exit 0; }
exec 8>"$STATE_DIR/deploy.lock"
if ! flock -n 8; then
  log "deploy in progress; skipping heal tick"
  exit 0
fi
flock -u 8

# --- state -----------------------------------------------------------------
consecutive=0; attempts=0; window_start=0; last_alert=0; alerted=0
if [ -f "$STATE_FILE" ]; then
  # shellcheck disable=SC1090
  . "$STATE_FILE" 2>/dev/null || true
fi
save_state() {
  printf 'consecutive=%s\nattempts=%s\nwindow_start=%s\nlast_alert=%s\nalerted=%s\n' \
    "$consecutive" "$attempts" "$window_start" "$last_alert" "$alerted" >"$STATE_FILE.tmp" \
    && mv "$STATE_FILE.tmp" "$STATE_FILE"
}

# --- probes ----------------------------------------------------------------
runner_health=""
runner_ok() {
  runner_health="$(curl -fsS --max-time 5 http://127.0.0.1:8080/health 2>/dev/null || true)"
  [ -n "$runner_health" ]
}
caddy_ok() {
  local domain
  domain="$(env_value RUNNER_DOMAIN)"; [ -n "$domain" ] || domain=runner.syncbay.app
  curl -fsSk --max-time 5 --resolve "$domain:443:127.0.0.1" \
    "https://$domain/health" >/dev/null 2>&1 || return 1
  # Ingress on but running config has no on-demand TLS = stale bind-mount
  # inode (file swapped, container never recreated): tenant SNI fails
  # with no ACME attempt while runner health stays green. Treat as
  # unhealthy so the ladder force-recreates Caddy.
  if [ "$(env_value RUNNER_HOST_INGRESS)" = "on" ]; then
    curl -fsS --max-time 5 http://127.0.0.1:2019/config/ 2>/dev/null \
      | grep -q '"on_demand":true' || return 1
  fi
}
active_jobs() {
  printf '%s' "$runner_health" \
    | sed -n 's/.*"activeJobs"[[:space:]]*:[[:space:]]*\([0-9][0-9]*\).*/\1/p'
}
wait_healthy() {
  local i
  for i in $(seq 1 "$WAIT_TRIES"); do
    if runner_ok && caddy_ok; then return 0; fi
    [ "$WAIT_SLEEP" != "0" ] && sleep "$WAIT_SLEEP"
  done
  runner_ok && caddy_ok
}

alert() {
  # $1 = status (unrecoverable|recovered). Webhook URL never logged.
  local status="$1" webhook
  webhook="$(env_value SYNCBAY_WATCHDOG_ALERT_WEBHOOK)"
  log "ALERT $status: runner/Caddy health (attempts=$attempts)"
  if [ -n "$webhook" ]; then
    curl -fsS --max-time 10 -X POST -H 'Content-Type: application/json' \
      -d "{\"source\":\"syncbay-watchdog\",\"status\":\"$status\",\"host\":\"runner\"}" \
      "$webhook" >/dev/null 2>&1 || log "alert webhook delivery failed"
  fi
}

# --- healthy path ------------------------------------------------------------
if runner_ok && caddy_ok; then
  if [ "$alerted" = "1" ]; then
    alert recovered
  fi
  consecutive=0; attempts=0; window_start=0; alerted=0
  save_state
  exit 0
fi

consecutive=$((consecutive + 1))
log "unhealthy tick $consecutive/$FAIL_THRESHOLD (runner/caddy probe failed)"
if [ "$consecutive" -lt "$FAIL_THRESHOLD" ]; then
  save_state
  exit 0
fi

# Window bookkeeping: attempts reset after WINDOW seconds.
if [ "$window_start" = "0" ] || [ $((NOW - window_start)) -ge "$WINDOW" ]; then
  window_start="$NOW"; attempts=0
fi

if [ "$attempts" -ge "$MAX_ATTEMPTS" ]; then
  if [ $((NOW - last_alert)) -ge "$ALERT_COOLDOWN" ]; then
    alert unrecoverable
    last_alert="$NOW"; alerted=1
  else
    log "still unrecoverable; alert suppressed by cooldown"
  fi
  save_state
  exit 1
fi

attempts=$((attempts + 1))
save_state
log "heal attempt $attempts/$MAX_ATTEMPTS"

# Docker daemon itself down? Bring it back before anything else.
if ! docker info >/dev/null 2>&1; then
  log "docker daemon unreachable; starting docker"
  systemctl start docker >/dev/null 2>&1 || service docker start >/dev/null 2>&1 || true
fi

# Rung a: invalid live Caddyfile -> restore known-good, validate, restart.
validate_caddyfile() {
  docker run --rm -v "$PWD/$1:/etc/caddy/Caddyfile:ro" \
    --env-file "$ENV_FILE" "$CADDY_IMAGE" \
    caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1
}
if ! validate_caddyfile "$CADDYFILE"; then
  log "live Caddyfile invalid; restoring known-good copy"
  candidate="$CADDYFILE"
  [ "$(env_value RUNNER_HOST_INGRESS)" = "on" ] && candidate="$INGRESS_CADDYFILE"
  restored=""
  for src in "$CADDYFILE_BACKUP" "$candidate"; do
    if [ -f "$src" ] && validate_caddyfile "$src"; then
      cp "$src" "$CADDYFILE.tmp" && mv "$CADDYFILE.tmp" "$CADDYFILE"
      restored="$src"; break
    fi
  done
  if [ -n "$restored" ]; then
    log "Caddyfile restored from $restored"
    # Force-recreate: single-file bind mount + mv = new inode the old
    # container never sees on plain up/restart.
    docker compose -f "$COMPOSE_FILE" up -d --no-build --force-recreate caddy >/dev/null 2>&1 || true
    if wait_healthy; then
      log "healed by Caddyfile restore"
      consecutive=0; attempts=0; window_start=0
      [ "$alerted" = "1" ] && { alert recovered; alerted=0; }
      save_state; exit 0
    fi
  else
    log "no valid Caddyfile candidate found (backup/candidate both invalid)"
  fi
fi

runner_is_ok=0; caddy_is_ok=0
runner_ok && runner_is_ok=1
caddy_ok && caddy_is_ok=1
jobs="$(active_jobs)"; [ -n "$jobs" ] || jobs=0

# Rungs b-d, escalating with the attempt number.
if [ "$attempts" -eq 1 ]; then
  # Start anything exited, restart only what is unhealthy.
  docker compose -f "$COMPOSE_FILE" up -d --no-build >/dev/null 2>&1 || true
  if [ "$runner_is_ok" = "0" ] && [ "$jobs" -eq 0 ]; then
    log "restarting runner"
    docker compose -f "$COMPOSE_FILE" restart runner >/dev/null 2>&1 || true
  elif [ "$runner_is_ok" = "0" ]; then
    log "runner unhealthy but $jobs active job(s); not restarting mid-build"
  fi
  if [ "$caddy_is_ok" = "0" ]; then
    # Recreate, not restart: a swapped Caddyfile (new bind-mount inode)
    # only reaches Caddy in a fresh container.
    log "force-recreating caddy"
    docker compose -f "$COMPOSE_FILE" up -d --no-build --force-recreate caddy >/dev/null 2>&1 || true
  fi
elif [ "$attempts" -eq 2 ]; then
  log "force-recreating unhealthy service(s)"
  [ "$runner_is_ok" = "0" ] && [ "$jobs" -eq 0 ] && \
    docker compose -f "$COMPOSE_FILE" up -d --no-build --force-recreate runner >/dev/null 2>&1 || true
  [ "$caddy_is_ok" = "0" ] && \
    docker compose -f "$COMPOSE_FILE" up -d --no-build --force-recreate caddy >/dev/null 2>&1 || true
else
  # Last rung: previous runner image, full recreate.
  if docker image inspect syncbay-runner:rollback >/dev/null 2>&1; then
    log "rolling back runner image to syncbay-runner:rollback"
    docker tag syncbay-runner:rollback syncbay-runner:latest >/dev/null 2>&1 || true
  fi
  docker compose -f "$COMPOSE_FILE" up -d --no-build --force-recreate >/dev/null 2>&1 || true
fi

if wait_healthy; then
  log "healed on attempt $attempts; no alert sent"
  consecutive=0; attempts=0; window_start=0
  [ "$alerted" = "1" ] && { alert recovered; alerted=0; }
  save_state
  exit 0
fi

log "still unhealthy after heal attempt $attempts"
save_state
# Alert immediately once the ladder is exhausted, not a tick later.
if [ "$attempts" -ge "$MAX_ATTEMPTS" ] && [ $((NOW - last_alert)) -ge "$ALERT_COOLDOWN" ]; then
  alert unrecoverable
  last_alert="$NOW"; alerted=1
  save_state
fi
exit 1
