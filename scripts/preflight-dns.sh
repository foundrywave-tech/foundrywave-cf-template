#!/usr/bin/env bash
# preflight-dns.sh — verify a domain's NS records point at Cloudflare.
# Cloudflare Pages + Workers require the zone to be on Cloudflare DNS.
#
# Usage: ./preflight-dns.sh example.com
# Exit:  0 = on Cloudflare, 1 = not on Cloudflare, 2 = lookup error

set -euo pipefail

DOMAIN="${1:-}"
if [[ -z "$DOMAIN" ]]; then
  echo "Usage: $0 <domain>" >&2
  exit 2
fi

if ! command -v dig >/dev/null 2>&1; then
  echo "Error: dig not installed" >&2
  exit 2
fi

# Query the apex NS records. Use Google's DNS to avoid local resolver caches.
NS_RECORDS=$(dig +short NS "$DOMAIN" @8.8.8.8 2>/dev/null || true)

if [[ -z "$NS_RECORDS" ]]; then
  echo "[preflight] No NS records found for $DOMAIN" >&2
  exit 2
fi

echo "[preflight] NS records for $DOMAIN:"
echo "$NS_RECORDS" | sed 's/^/  /'

if echo "$NS_RECORDS" | grep -qi "ns\.cloudflare\.com\."; then
  echo "[preflight] OK — $DOMAIN is on Cloudflare DNS"
  exit 0
fi

cat >&2 <<EOF

[preflight] FAIL — $DOMAIN is NOT on Cloudflare DNS.

Cloudflare Pages and Workers require the zone to be on Cloudflare DNS.
Add this domain at:  https://dash.cloudflare.com/?to=/:account/add-site

Then point the registrar's NS records at the Cloudflare nameservers shown
during onboarding, wait for propagation (usually < 1 hour), and re-run.
EOF
exit 1
