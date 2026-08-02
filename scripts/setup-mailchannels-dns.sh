#!/usr/bin/env bash
# setup-mailchannels-dns.sh — generate DKIM keys and write the three TXT records
# (SPF, lockdown, DKIM) for MailChannels.
#
# If the apex already has a MailChannels lockdown record matching our account
# (e.g. left over from a Lovable→Supabase era), sends from the apex are
# pre-warmed at MailChannels and we use the apex as the sender. Otherwise we
# fall back to the notify.<domain> subdomain, writing all three records there.
#
# Sending from the apex is preferred when available — the notify.* subdomain
# is a fresh sender at MailChannels and frequently triggers SDNF preflight
# bounces (see bucher2026 migration notes).
#
# Requirements:
#   - openssl on PATH
#   - CLOUDFLARE_API_TOKEN with Zone:DNS:Edit scope (export before running)
#   - MAILCHANNELS_ACCOUNT_ID (defaults to foundrywavestudio)
#
# Usage: ./setup-mailchannels-dns.sh <domain> <output-dir>
# Example: ./setup-mailchannels-dns.sh eugeniathornton.com ~/foundrywave-cf/secrets/eugeniathornton
#
# Output: the final line is `sender_domain=<chosen-domain>` so callers can parse it.

set -euo pipefail

DOMAIN="${1:-}"
OUTDIR="${2:-}"
MC_ACCOUNT="${MAILCHANNELS_ACCOUNT_ID:-foundrywavestudio}"
SELECTOR="mailchannels"

if [[ -z "$DOMAIN" || -z "$OUTDIR" ]]; then
  echo "Usage: $0 <domain> <output-dir>" >&2
  echo "Example: $0 eugeniathornton.com ~/foundrywave-cf/secrets/eugeniathornton" >&2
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
  | python3 -c "import json,sys; d=json.load(sys.stdin); r=d.get('result',[]); print(r[0]['id'] if r else '')")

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

# 4. Detect whether the apex is already wired to MailChannels (Lovable-era
#    leftover). If the apex lockdown TXT matches our account, prefer the
#    apex as sender — MailChannels considers it a warmed-up sender and
#    delivery just works. Otherwise fall back to notify.<domain>.
echo "[cf] Checking apex for existing MailChannels setup..."
APEX_LOCKDOWN=$(curl -fsS "https://api.cloudflare.com/client/v4/zones/${ZONE_ID}/dns_records?type=TXT&name=_mailchannels.${DOMAIN}" \
  -H "Authorization: Bearer ${CLOUDFLARE_API_TOKEN}" \
  | python3 -c "import json,sys; d=json.load(sys.stdin); print(d['result'][0]['content']) if d.get('result') else print('')" 2>/dev/null || true)

if [[ "$APEX_LOCKDOWN" == *"auth=$MC_ACCOUNT"* ]]; then
  SENDER_DOMAIN="$DOMAIN"
  echo "[cf] Apex lockdown matches $MC_ACCOUNT — using apex as sender ($SENDER_DOMAIN)"
  echo "[cf] Skipping SPF + lockdown writes (already present)"
else
  SENDER_DOMAIN="notify.${DOMAIN}"
  echo "[cf] No apex MailChannels setup — using subdomain ($SENDER_DOMAIN)"

  # Remove any NS delegations that hijack the notify subdomain (Lovable etc.)
  echo "[cf] Removing any NS delegations on $SENDER_DOMAIN..."
  NS_IDS=$(curl -fsS "https://api.cloudflare.com/client/v4/zones/${ZONE_ID}/dns_records?type=NS&name=${SENDER_DOMAIN}" \
    -H "Authorization: Bearer ${CLOUDFLARE_API_TOKEN}" \
    | grep -o '"id":"[^"]*"' | sed 's/"id":"//;s/"//' || true)
  for id in $NS_IDS; do
    echo "  - deleting NS record $id"
    curl -fsS -X DELETE "https://api.cloudflare.com/client/v4/zones/${ZONE_ID}/dns_records/${id}" \
      -H "Authorization: Bearer ${CLOUDFLARE_API_TOKEN}" >/dev/null
  done

  upsert_txt "$SENDER_DOMAIN" "v=spf1 include:relay.mailchannels.net ~all"
  upsert_txt "_mailchannels.$SENDER_DOMAIN" "v=mc1 auth=$MC_ACCOUNT"
fi

# DKIM safety: if a record already exists at this selector and its public
# key DIFFERS from ours, refuse to overwrite — overwriting would break a
# live mail flow signing with a key we don't have. Match means no-op. No
# match means write. Differ means bail unless DKIM_FORCE_OVERWRITE=1.
DKIM_NAME="$SELECTOR._domainkey.$SENDER_DOMAIN"
EXISTING_DKIM=$(curl -fsS "https://api.cloudflare.com/client/v4/zones/${ZONE_ID}/dns_records?type=TXT&name=${DKIM_NAME}" \
  -H "Authorization: Bearer ${CLOUDFLARE_API_TOKEN}" \
  | python3 -c "import json,sys; d=json.load(sys.stdin); print(d['result'][0]['content']) if d.get('result') else print('')" 2>/dev/null || true)

if [[ -n "$EXISTING_DKIM" ]]; then
  if [[ "$EXISTING_DKIM" == *"$PUB_KEY_BODY"* ]]; then
    echo "[cf] DKIM at $DKIM_NAME already matches our public key — no-op"
  elif [[ "${DKIM_FORCE_OVERWRITE:-0}" == "1" ]]; then
    echo "[cf] DKIM at $DKIM_NAME differs — DKIM_FORCE_OVERWRITE=1 set, overwriting..."
    upsert_txt "$DKIM_NAME" "v=DKIM1; k=rsa; p=$PUB_KEY_BODY"
  else
    echo "Error: DKIM record at $DKIM_NAME already exists with a DIFFERENT public key." >&2
    echo "       Existing: $EXISTING_DKIM" >&2
    echo "       Ours:     v=DKIM1; k=rsa; p=$PUB_KEY_BODY" >&2
    echo "       Refusing to overwrite — this would break live mail signing." >&2
    echo "       If the existing key is the right one to keep, copy its matching" >&2
    echo "       private key into $PRIV_KEY_PATH and re-run." >&2
    echo "       If you really want to rotate to a new key, re-run with" >&2
    echo "       DKIM_FORCE_OVERWRITE=1 (the live DKIM_PRIVATE_KEY secret in Pages" >&2
    echo "       must also be updated to match)." >&2
    exit 5
  fi
else
  upsert_txt "$DKIM_NAME" "v=DKIM1; k=rsa; p=$PUB_KEY_BODY"
fi

cat <<EOF

[done] MailChannels DNS configured for $SENDER_DOMAIN
       Private key: $PRIV_KEY_PATH (mode 600, never commit)

Next: set Worker secret with the private key:
  wrangler pages secret put DKIM_PRIVATE_KEY --project-name <project>
  # paste contents of $PRIV_KEY_PATH

Verify (after DNS propagation, usually < 5 min):
  curl -X POST https://api.mailchannels.net/tx/v1/check-domain \\
    -H "X-Api-Key: \$MAILCHANNELS_API_KEY" \\
    -H "Content-Type: application/json" \\
    -d '{"identity": "$SENDER_DOMAIN"}'

sender_domain=$SENDER_DOMAIN
EOF
