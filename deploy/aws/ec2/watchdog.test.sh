#!/bin/bash
# Stubbed tests for watchdog.sh: no Docker, no network, no systemd.
# Run: bash deploy/aws/ec2/watchdog.test.sh
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
PASS=0; FAIL=0
ok()   { PASS=$((PASS+1)); echo "ok - $1"; }
bad()  { FAIL=$((FAIL+1)); echo "FAIL - $1"; }
check(){ if eval "$2"; then ok "$1"; else bad "$1"; fi; }

setup() {
  SB="$(mktemp -d)"
  mkdir -p "$SB/repo/deploy/aws/ec2" "$SB/state" "$SB/bin" "$SB/stub"
  cp "$HERE/watchdog.sh" "$SB/repo/deploy/aws/ec2/"
  echo "valid" >"$SB/repo/deploy/aws/ec2/Caddyfile"
  echo "valid" >"$SB/repo/deploy/aws/ec2/Caddyfile.ingress.example"
  echo "valid" >"$SB/state/Caddyfile.pre-deploy.bak"
  cat >"$SB/runner.env" <<'EOF'
RUNNER_DOMAIN=runner.syncbay.app
RUNNER_HOST_INGRESS=on
SYNCBAY_WATCHDOG_ALERT_WEBHOOK=https://alerts.example.invalid/hook
EOF
  # curl stub: health from stub flags; webhook POST recorded.
  cat >"$SB/bin/curl" <<'EOS'
#!/bin/bash
for a in "$@"; do
  case "$a" in
    *alerts.example.invalid*) echo "$*" >>"$STUB_DIR/alerts"; exit 0;;
    *127.0.0.1:8080/health*)
      [ -f "$STUB_DIR/runner_ok" ] && { echo '{"status":"ok","activeJobs":0}'; exit 0; }
      exit 7;;
    *runner.syncbay.app/health*)
      [ -f "$STUB_DIR/caddy_ok" ] && { echo '{"status":"ok"}'; exit 0; }
      exit 7;;
  esac
done
exit 0
EOS
  # docker stub: validate fails on INVALID file; heal actions flip flags
  # unless STUB_DIR/never_heal exists.
  cat >"$SB/bin/docker" <<'EOS'
#!/bin/bash
echo "$*" >>"$STUB_DIR/docker.log"
case "$*" in
  "info") exit 0;;
  *"caddy validate"*)
    for a in "$@"; do case "$a" in *:/etc/caddy/Caddyfile:ro)
      f="${a%%:/etc/caddy/Caddyfile:ro}"
      grep -q INVALID "$f" && exit 1 || exit 0;; esac; done
    exit 0;;
  *"image inspect"*) exit 0;;
  *restart*runner*|*force-recreate*runner*|*"up -d --no-build"*)
    [ -f "$STUB_DIR/never_heal" ] || touch "$STUB_DIR/runner_ok";;
esac
case "$*" in
  *restart*caddy*|*force-recreate*caddy*|*"up -d --no-build"*)
    [ -f "$STUB_DIR/never_heal" ] || touch "$STUB_DIR/caddy_ok";;
esac
exit 0
EOS
  chmod +x "$SB/bin/curl" "$SB/bin/docker"
  export STUB_DIR="$SB/stub"
}
run_wd() {
  PATH="$SB/bin:$PATH" STUB_DIR="$SB/stub" \
  SYNCBAY_RUNNER_ENV="$SB/runner.env" SYNCBAY_STATE_DIR="$SB/state" \
  SYNCBAY_WATCHDOG_WAIT_TRIES=2 SYNCBAY_WATCHDOG_WAIT_SLEEP=0 \
  SYNCBAY_WATCHDOG_NOW="${NOW:-1000000}" \
  bash "$SB/repo/deploy/aws/ec2/watchdog.sh" >"$SB/out.log" 2>&1
  echo $?
}
teardown() { rm -rf "$SB"; }

# 1. Healthy: no-op, no alert, no docker heal.
setup; touch "$SB/stub/runner_ok" "$SB/stub/caddy_ok"
rc="$(run_wd)"
check "healthy exits 0" "[ $rc -eq 0 ]"
check "healthy sends no alert" "[ ! -f $SB/stub/alerts ]"
check "healthy runs no docker heal" "[ ! -f $SB/stub/docker.log ]"
teardown

# 2. Transient single failure below threshold: no heal yet.
setup; touch "$SB/stub/runner_ok"   # caddy down, first tick
rc="$(run_wd)"
check "first failure waits (threshold)" "[ $rc -eq 0 ] && [ ! -f $SB/stub/caddy_ok ]"
# Second tick heals by restarting caddy, still no alert.
rc="$(run_wd)"
check "second tick heals caddy" "[ $rc -eq 0 ] && [ -f $SB/stub/caddy_ok ]"
check "self-healed sends no alert" "[ ! -f $SB/stub/alerts ]"
teardown

# 3. Invalid live Caddyfile (the 2027-01-02 incident): restore backup.
setup; touch "$SB/stub/runner_ok"
echo "INVALID interval" >"$SB/repo/deploy/aws/ec2/Caddyfile"
run_wd >/dev/null; rc="$(run_wd)"
check "invalid Caddyfile restored from backup" \
  "[ $rc -eq 0 ] && grep -qx valid $SB/repo/deploy/aws/ec2/Caddyfile"
check "Caddyfile heal sends no alert" "[ ! -f $SB/stub/alerts ]"
teardown

# 4. Unrecoverable: ladder exhausts, exactly one alert, cooldown holds.
setup; touch "$SB/stub/never_heal"
NOW=1000000 run_wd >/dev/null
for i in 1 2 3; do NOW=1000000 run_wd >/dev/null; done
check "unrecoverable alerts once" \
  "[ -f $SB/stub/alerts ] && [ \$(wc -l < $SB/stub/alerts) -eq 1 ]"
NOW=1000100 run_wd >/dev/null
check "alert cooldown suppresses repeats" "[ \$(wc -l < $SB/stub/alerts) -eq 1 ]"
# Recovery after alert -> recovered notice.
rm "$SB/stub/never_heal"; touch "$SB/stub/runner_ok" "$SB/stub/caddy_ok"
NOW=1000200 run_wd >/dev/null
check "recovery notice after alert" \
  "[ \$(wc -l < $SB/stub/alerts) -eq 2 ] && grep -q recovered $SB/stub/alerts"
teardown

# 5. Deploy in progress: watchdog skips, never fights deploy.sh.
setup
( flock -x "$SB/state/deploy.lock" sleep 3 ) &
sleep 0.3
rc="$(run_wd)"
check "deploy lock skips tick" "[ $rc -eq 0 ] && grep -q 'deploy in progress' $SB/out.log"
wait
teardown

echo "watchdog tests: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
