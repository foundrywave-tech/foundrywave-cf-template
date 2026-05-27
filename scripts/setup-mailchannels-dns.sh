#!/usr/bin/env bash
# setup-mailchannels-dns.sh — generate DKIM keys and write the three TXT records
# (SPF, lockdown, DKIM) for MailChannels on the notify.<domain> subdomain.
#
# Requirements:
#   - openssl on PATH
#   - CLOUDFLARE_API_TOKEN with Zone:DNS:Edit scope (export before running)
#   - MAILCHANNELS_ACCOUNT_ID (defaults to foundrywavestudio)
#
# Usage: ./setup-mailchannels-dns.sh <domain> <output-dir>
# Example: ./setup-mailchannels-dns.sh eugeniathornton.com ~/lovable/secrets/eugeniathornton

set -euo pipefail

DOMAIN="${1:-}"
OUTDIR="${2:-}"
MC_ACCOUNT="${MAILCHANNELS_ACCOUNT_ID:-foundrywavestudio}"
SELECTOR="mailchannels"
SUBDOMAIN="notify.${DOMAIN}"

if [[ -z "$DOMAIN" || -z "$OUTDIR" ]]; then
  echo "Usage: $0 <domain> <output-dir>" >&2
  echo "Example: $0 eugeniathornton.com ~/lovable/secrets/eugeniathornton" >&2
  exit 2
fi

if [[ -z "${CLOUDFLARE_API_TOKEN:-}" ]]; then
  echo "Error: CLOUDFLARE_API_TOKEN not set" >&2
  echo "Create one at: https://dash.cloudflare.com/profile/api-tokens (Zone:DNS:Edit scope)" >&2
  exit 2
fi

mkdir -p "$OUTDIR"
PRIV_KEY_PATH="$OUTDIR/dkim_private.pem"

# 1. Generate DKIM keypair (skip if exists)
if [[ -f "$PRIV_KEY_PATH" ]]; then
  echo "[dkim] Reusing existing key at $PRIV_KEY_PATH"
else
  echo "[dkim] Generating 2048-bit RSA keypair..."
  openssl genrsa -out "$PRIV_KEY_PATH" 2048 2>/dev/null
  chmod 600 "$PRIV_KEY_PATH"
fi

PUB_KEY_BODY=$(openssl rsa -in "$PRIV_KEY_PATH" -pubout 2>/dev/null \
  | grep -v "^-----" | tr -d '\n')

# 2. Resolve Cloudflare zone ID
echo "[cf] Resolving zone ID for $DOMAIN..."
ZONE_ID=$(curl -fsS "https://api.cloudflare.com/client/v4/zones?name=${DOMAIN}" \
  -H "Authorization: Bearer ${CLOUDFLARE_API_TOKEN}" \
  -H "Content-Type: application/json" \
  | sed -n 's/.*"id":"\([^"]*\)".*/\1/p' | head -1)

if [[ -z "$ZONE_ID" ]]; then
  echo "Error: could not find Cloudflare zone for $DOMAIN" >&2
  exit 3
fi
echo "[cf] Zone ID: $ZONE_ID"

# 3. Helper: upsert a TXT record (delete existing same-name first, then create)
upsert_txt() {
  local name="$1"
  local content="$2"

  echo "[cf] Upserting TXT $name"

  # Delete any existing TXT at this exact name
  local existing
  existing=$(curl -fsS "https://api.cloudflare.com/client/v4/zones/${ZONE_ID}/dns_records?type=TXT&name=${name}" \
    -H "Authorization: Bearer ${CLOUDFLARE_API_TOKEN}" \
    | grep -o '"id":"[^"]*"' | sed 's/"id":"//;s/"//' || true)

  for id in $existing; do
    curl -fsS -X DELETE "https://api.cloudflare.com/client/v4/zones/${ZONE_ID}/dns_records/${id}" \
      -H "Authorization: Bearer ${CLOUDFLARE_API_TOKEN}" >/dev/null
  done

  # Create the new record
  curl -fsS -X POST "https://api.cloudflare.com/client/v4/zones/${ZONE_ID}/dns_records" \
    -H "Authorization: Bearer ${CLOUDFLARE_API_TOKEN}" \
    -H "Content-Type: application/json" \
    --data "$(printf '{"type":"TXT","name":"%s","content":%s,"ttl":1}' "$name" "$(printf '%s' "$content" | python3 -c 'import json,sys; print(json.dumps(sys.stdin.read()))')")" \
    >/dev/null
}

# 4. Helper: delete any NS records that hijack the notify subdomain (Lovable etc.)
echo "[cf] Removing any NS delegations on $SUBDOMAIN..."
NS_IDS=$(curl -fsS "https://api.cloudflare.com/client/v4/zones/${ZONE_ID}/dns_records?type=NS&name=${SUBDOMAIN}" \
  -H "Authorization: Bearer ${CLOUDFLARE_API_TOKEN}" \
  | grep -o '"id":"[^"]*"' | sed 's/"id":"//;s/"//' || true)
for id in $NS_IDS; do
  echo "  - deleting NS record $id"
  curl -fsS -X DELETE "https://api.cloudflare.com/client/v4/zones/${ZONE_ID}/dns_records/${id}" \
    -H "Authorization: Bearer ${CLOUDFLARE_API_TOKEN}" >/dev/null
done

# 5. Upsert SPF, lockdown, DKIM
upsert_txt "$SUBDOMAIN" "v=spf1 include:relay.mailchannels.net ~all"
upsert_txt "_mailchannels.$SUBDOMAIN" "v=mc1 auth=$MC_ACCOUNT"
upsert_txt "$SELECTOR._domainkey.$SUBDOMAIN" "v=DKIM1; k=rsa; p=$PUB_KEY_BODY"

cat <<EOF

[done] MailChannels DNS configured for $SUBDOMAIN
       Private key: $PRIV_KEY_PATH (mode 600, never commit)

Next: set Worker secret with the private key:
  wrangler pages secret put DKIM_PRIVATE_KEY --project-name <project>
  # paste contents of $PRIV_KEY_PATH

Verify (after DNS propagation, usually < 5 min):
  curl -X POST https://api.mailchannels.net/tx/v1/check-domain \\
    -H "X-Api-Key: \$MAILCHANNELS_API_KEY" \\
    -H "Content-Type: application/json" \\
    -d '{"identity": "$SUBDOMAIN"}'
EOF
