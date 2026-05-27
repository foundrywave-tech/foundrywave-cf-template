#!/usr/bin/env bash
# setup-alternate-domain.sh — point an alternate domain at the canonical via
# edge-level 301 redirect. Does NOT add the alternate domain to your Pages
# project — the alt domain should never serve content directly (SEO duplicate-
# content avoidance). All requests get 301'd at Cloudflare's edge.
#
# What it does:
#   1. Resolves the alt domain's Cloudflare zone
#   2. Deletes any old A records that point at Lovable hosting (185.158.x.x)
#   3. Adds proxied A records (apex + www) → 192.0.2.1 (RFC-5737 reserved IP)
#      so requests reach Cloudflare's edge for the redirect rule to fire
#   4. Replaces the zone's http_request_dynamic_redirect ruleset with a single
#      rule: any request to apex or www → 301 to https://<canonical>{uri}
#
# Requirements:
#   - openssl, curl, jq on PATH
#   - CLOUDFLARE_API_TOKEN with Zone:DNS:Edit + Zone:Single Redirects:Edit
#     on the alt-domain zone
#
# Usage: ./setup-alternate-domain.sh <alt-domain> <canonical-domain>
# Example: ./setup-alternate-domain.sh genethornton.biz eugeniathornton.com

set -euo pipefail

ALT="${1:-}"
CANONICAL="${2:-}"

if [[ -z "$ALT" || -z "$CANONICAL" ]]; then
  cat >&2 <<EOF
Usage: $0 <alt-domain> <canonical-domain>

Example:
  $0 genethornton.biz eugeniathornton.com

  This 301-redirects every request to https://genethornton.biz/* AND
  https://www.genethornton.biz/* to the matching path on
  https://eugeniathornton.com/, preserving query strings.
EOF
  exit 2
fi

if [[ -z "${CLOUDFLARE_API_TOKEN:-}" ]]; then
  echo "Error: CLOUDFLARE_API_TOKEN not set" >&2
  echo "Required scopes: Zone:DNS:Edit + Zone:Single Redirects:Edit" >&2
  exit 2
fi

api() {
  curl -fsS -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" -H "Content-Type: application/json" "$@"
}

echo "[1/4] Resolving zone for $ALT..."
ZONE_ID=$(api "https://api.cloudflare.com/client/v4/zones?name=$ALT" | jq -r '.result[0].id')
if [[ -z "$ZONE_ID" || "$ZONE_ID" == "null" ]]; then
  echo "Error: $ALT is not a Cloudflare zone on this account" >&2
  exit 3
fi
echo "      zone $ZONE_ID"

echo "[2/4] Removing any A records pointing at Lovable hosting (185.158.133.1)..."
LOVABLE_IDS=$(api "https://api.cloudflare.com/client/v4/zones/$ZONE_ID/dns_records?type=A&content=185.158.133.1" \
  | jq -r '.result[].id')
for id in $LOVABLE_IDS; do
  echo "      deleting $id"
  api -X DELETE "https://api.cloudflare.com/client/v4/zones/$ZONE_ID/dns_records/$id" >/dev/null
done

echo "[3/4] Adding proxied placeholder A records..."
for name in "$ALT" "www.$ALT"; do
  # Skip if already exists pointing to 192.0.2.1
  existing=$(api "https://api.cloudflare.com/client/v4/zones/$ZONE_ID/dns_records?type=A&name=$name&content=192.0.2.1" \
    | jq -r '.result[0].id // empty')
  if [[ -n "$existing" ]]; then
    echo "      $name placeholder already exists ($existing) — skipping"
    continue
  fi
  api -X POST "https://api.cloudflare.com/client/v4/zones/$ZONE_ID/dns_records" \
    --data "$(printf '{"type":"A","name":"%s","content":"192.0.2.1","ttl":1,"proxied":true,"comment":"Edge-level 301 placeholder — redirected to %s"}' "$name" "$CANONICAL")" \
    | jq -r '"      created A " + .result.name'
done

echo "[4/4] Setting Single Redirect rule (apex + www → $CANONICAL)..."
RULE_JSON=$(cat <<EOF
{
  "rules": [
    {
      "action": "redirect",
      "action_parameters": {
        "from_value": {
          "status_code": 301,
          "target_url": {
            "expression": "concat(\"https://$CANONICAL\", http.request.uri)"
          },
          "preserve_query_string": false
        }
      },
      "expression": "(http.host eq \"$ALT\") or (http.host eq \"www.$ALT\")",
      "description": "301 $ALT → $CANONICAL",
      "enabled": true
    }
  ]
}
EOF
)
api -X PUT "https://api.cloudflare.com/client/v4/zones/$ZONE_ID/rulesets/phases/http_request_dynamic_redirect/entrypoint" \
  --data "$RULE_JSON" \
  | jq '{success, rule_count: (.result.rules // [] | length), description: .result.rules[0].description}'

cat <<EOF

[done] $ALT is now 301-redirecting to $CANONICAL at Cloudflare's edge.

Verify:
  curl -sI https://$ALT/                         # expect 301 → https://$CANONICAL/
  curl -sI https://www.$ALT/foo?a=1              # expect 301 → https://$CANONICAL/foo?a=1
EOF
