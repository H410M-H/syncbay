#!/usr/bin/env bash
# Deploy Cloudflare Worker: syncbay-host-proxy
#
# Rewrites Host header for *.syncbay.app service subdomains to www.syncbay.app
# so Amplify Gen3's CloudFront accepts the request. Preserves the original
# host in x-forwarded-host, which proxy.ts reads for service routing.
#
# Usage:
#   export CF_API_TOKEN="cfat_..."
#   bash deploy/aws/cf-worker-deploy.sh

set -euo pipefail

CF_ZONE_ID="f7d40d6c63c1c11c00aa212c0930242a"
CF_ACCOUNT_ID="c678cf5c0fc5ef3806edacc18e6a762d"
CF_API_TOKEN="${CF_API_TOKEN:?CF_API_TOKEN env var required}"
API="https://api.cloudflare.com/client/v4"
WORKER_NAME="syncbay-host-proxy"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
WORKER_FILE="$SCRIPT_DIR/cf-service-proxy-worker.js"

echo "→ Uploading Worker script: $WORKER_NAME"
UPLOAD=$(curl -sfS -X PUT \
  "$API/accounts/$CF_ACCOUNT_ID/workers/scripts/$WORKER_NAME" \
  -H "Authorization: Bearer $CF_API_TOKEN" \
  -F "metadata={\"main_module\":\"worker.js\"};type=application/json" \
  -F "worker.js=@$WORKER_FILE;filename=worker.js;type=application/javascript+module")

if ! echo "$UPLOAD" | python3 -c "import json,sys; d=json.load(sys.stdin); sys.exit(0 if d.get('success') else 1)" 2>/dev/null; then
  echo "✗ Worker upload failed:"
  echo "$UPLOAD" | python3 -c "import json,sys; print(json.dumps(json.load(sys.stdin).get('errors',[]), indent=2))" 2>/dev/null
  exit 1
fi
echo "  Worker uploaded OK"

echo "→ Creating zone route: *.syncbay.app/*"
# Check if route already exists
EXISTING_ROUTES=$(curl -sfS "$API/zones/$CF_ZONE_ID/workers/routes" \
  -H "Authorization: Bearer $CF_API_TOKEN")

EXISTING=$(echo "$EXISTING_ROUTES" | python3 -c "
import json,sys
routes = json.load(sys.stdin).get('result',[])
for r in routes:
    if r.get('pattern') == '*.syncbay.app/*' and r.get('script') == '$WORKER_NAME':
        print(r['id'])
        break
" 2>/dev/null)

if [ -n "$EXISTING" ]; then
  echo "  Route already exists (ID: $EXISTING) — skipping"
else
  ROUTE=$(curl -sfS -X POST \
    "$API/zones/$CF_ZONE_ID/workers/routes" \
    -H "Authorization: Bearer $CF_API_TOKEN" \
    -H "Content-Type: application/json" \
    --data "{\"pattern\":\"*.syncbay.app/*\",\"script\":\"$WORKER_NAME\"}")
  if echo "$ROUTE" | python3 -c "import json,sys; d=json.load(sys.stdin); sys.exit(0 if d.get('success') else 1)" 2>/dev/null; then
    ROUTE_ID=$(echo "$ROUTE" | python3 -c "import json,sys; print(json.load(sys.stdin)['result']['id'])")
    echo "  Route created (ID: $ROUTE_ID)"
  else
    echo "✗ Route creation failed:"
    echo "$ROUTE" | python3 -c "import json,sys; print(json.dumps(json.load(sys.stdin).get('errors',[]), indent=2))" 2>/dev/null
    exit 1
  fi
fi

echo "✓ Worker deployed. Service subdomains (e.g. web-production.syncbay.app) will"
echo "  now route to Amplify with Host: www.syncbay.app + x-forwarded-host preserved."
