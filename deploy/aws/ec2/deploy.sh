#!/bin/bash
# Idempotent runner deploy/update on the EC2 host.
set -euo pipefail
cd "$(dirname "$0")/../../.."

test -f /etc/syncbay/runner.env || { echo "Missing /etc/syncbay/runner.env"; exit 1; }
grep -q '^RUNNER_SECRET=.\+' /etc/syncbay/runner.env || { echo "RUNNER_SECRET is empty in /etc/syncbay/runner.env"; exit 1; }

git pull --ff-only || true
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

docker compose -f deploy/aws/ec2/docker-compose.yml up -d --build

for i in $(seq 1 30); do
  curl -fsS http://127.0.0.1:8080/health && echo && echo "Runner healthy" && exit 0
  sleep 2
done
echo "Runner did not become healthy; logs:" >&2
docker compose -f deploy/aws/ec2/docker-compose.yml logs --tail 50 runner >&2
exit 1
