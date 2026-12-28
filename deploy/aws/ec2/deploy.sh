#!/bin/bash
# Idempotent runner deploy/update on the EC2 host (manual update path; no auto-updater
# on this kit). Run over SSM: bash deploy/aws/ec2/deploy.sh
set -euo pipefail
cd "$(dirname "$0")/../../.."

test -f /etc/syncbay/runner.env || { echo "Missing /etc/syncbay/runner.env"; exit 1; }
grep -q '^RUNNER_SECRET=' /etc/syncbay/runner.env || { echo "RUNNER_SECRET missing in /etc/syncbay/runner.env"; exit 1; }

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

# Fail hard on a dirty/diverged checkout instead of silently building stale code.
if [ -n "$(git status --porcelain)" ]; then
  echo "Working tree is dirty; refusing to update. Inspect with: git status" >&2
  exit 1
fi
git pull --ff-only
echo "Updating runner from $(git rev-parse --short HEAD)"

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
sed -i '/^RUNNER_BUILDX_CACHE=false$/d' /etc/syncbay/runner.env || true

# Build while the old runner keeps serving, re-check idleness, then swap.
docker compose -f deploy/aws/ec2/docker-compose.yml build runner
check_active_jobs
docker compose -f deploy/aws/ec2/docker-compose.yml up -d --no-build

for i in $(seq 1 30); do
  curl -fsS http://127.0.0.1:8080/health && echo && echo "Runner healthy" && exit 0
  sleep 2
done
echo "Runner did not become healthy; logs:" >&2
docker compose -f deploy/aws/ec2/docker-compose.yml logs --tail 50 runner >&2
echo "Rollback: docker tag syncbay-runner:rollback syncbay-runner:latest && docker compose -f deploy/aws/ec2/docker-compose.yml up -d --no-build" >&2
exit 1
