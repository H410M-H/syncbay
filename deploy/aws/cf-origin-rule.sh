#!/usr/bin/env bash
# Cloudflare Origin Rule: route *.syncbay.app service subdomains through Amplify
#
# Problem: Amplify Gen3 doesn't support wildcard domains. Any service subdomain
# (e.g. web-production.syncbay.app) gets HTTP 403 from Amplify's CloudFront
# because it doesn't recognise the Host header.
#
# Fix: Cloudflare Origin Rule overrides the Host header sent to Amplify
# to "www.syncbay.app" (a registered domain). Cloudflare still sets
# x-forwarded-host to the original requested host, which proxy.ts reads
# for service routing.
#
# Usage:
#   export CF_API_TOKEN="cfat_..."
#   bash deploy/aws/cf-origin-rule.sh

# NOTE: Origin Rules with Host override require a Cloudflare Pro plan or higher.
# On the Free plan this script will fail with "not entitled to use the Origin Host override".
# Use cf-worker-deploy.sh instead (Cloudflare Worker, free tier).

set -euo pipefail

CF_ZONE_ID="f7d40d6c63c1c11c00aa212c0930242a"
CF_API_TOKEN="${CF_API_TOKEN:?CF_API_TOKEN env var required}"
API="https://api.cloudflare.com/client/v4"

echo "→ Getting existing http_request_origin ruleset for zone $CF_ZONE_ID"

# Get the existing ruleset (or create it)
RULESET=$(curl -sfS -X GET \
  "$API/zones/$CF_ZONE_ID/rulesets/phases/http_request_origin/entrypoint" \
  -H "Authorization: Bearer $CF_API_TOKEN" \
  -H "Content-Type: application/json" 2>&1) || true

if echo "$RULESET" | python3 -c "import json,sys; d=json.load(sys.stdin); sys.exit(0 if d.get('success') else 1)" 2>/dev/null; then
  RULESET_ID=$(echo "$RULESET" | python3 -c "import json,sys; print(json.load(sys.stdin)['result']['id'])")
  echo "  Existing ruleset ID: $RULESET_ID"

  # Check if our rule already exists
  EXISTING=$(echo "$RULESET" | python3 -c "
import json,sys
rules = json.load(sys.stdin).get('result',{}).get('rules',[])
for r in rules:
  if 'syncbay.app service subdomains' in r.get('description',''):
    print(r['id'])
    break
" 2>/dev/null)

  if [ -n "$EXISTING" ]; then
    echo "  Rule already exists (ID: $EXISTING) — skipping"
    exit 0
  fi

  # Add rule to existing ruleset
  echo "→ Adding Origin Rule to existing ruleset"
  RESULT=$(curl -sfS -X POST \
    "$API/zones/$CF_ZONE_ID/rulesets/$RULESET_ID/rules" \
    -H "Authorization: Bearer $CF_API_TOKEN" \
    -H "Content-Type: application/json" \
    --data '{
      "action": "set_config",
      "action_parameters": {
        "host_header": "www.syncbay.app"
      },
      "expression": "(http.host matches \".+\\.syncbay\\.app\" and not http.host in {\"www.syncbay.app\" \"syncbay.app\" \"runner.syncbay.app\" \"cname.syncbay.app\"})",
      "description": "Route *.syncbay.app service subdomains to Amplify via www host",
      "enabled": true
    }')
else
  # Create new ruleset with the rule
  echo "→ Creating new http_request_origin ruleset"
  RESULT=$(curl -sfS -X PUT \
    "$API/zones/$CF_ZONE_ID/rulesets/phases/http_request_origin/entrypoint" \
    -H "Authorization: Bearer $CF_API_TOKEN" \
    -H "Content-Type: application/json" \
    --data '{
      "name": "default",
      "kind": "zone",
      "phase": "http_request_origin",
      "rules": [{
        "action": "set_config",
        "action_parameters": {
          "host_header": "www.syncbay.app"
        },
        "expression": "(http.host matches \".+\\.syncbay\\.app\" and not http.host in {\"www.syncbay.app\" \"syncbay.app\" \"runner.syncbay.app\" \"cname.syncbay.app\"})",
        "description": "Route *.syncbay.app service subdomains to Amplify via www host",
        "enabled": true
      }]
    }')
fi

if echo "$RESULT" | python3 -c "import json,sys; d=json.load(sys.stdin); sys.exit(0 if d.get('success') else 1)" 2>/dev/null; then
  echo "✓ Origin Rule created successfully"
  echo "  Service subdomains (e.g. web-production.syncbay.app) will now route"
  echo "  through Amplify with Host: www.syncbay.app + x-forwarded-host preserved."
else
  echo "✗ Failed:"
  echo "$RESULT" | python3 -c "import json,sys; d=json.load(sys.stdin); print(json.dumps(d.get('errors',[]), indent=2))" 2>/dev/null
  exit 1
fi
