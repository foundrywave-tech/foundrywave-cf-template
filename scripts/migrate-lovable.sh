#!/usr/bin/env bash
# migrate-lovable.sh — full per-project migration orchestrator.
#
# Given a path to a cloned Lovable repo and a domain, this script:
#   0. Preflight: confirm domain is on Cloudflare DNS
#   1. Branch the repo to `cloudflare`
#   2. Strip supabase/ and src/integrations/supabase
#   3. Copy template's functions/ + public/_redirects
#   4. Render wrangler.toml from wrangler.toml.template with project values
#   5. Run codemod on src/ to swap supabase calls for fetch
#   6. Drop @supabase/supabase-js from package.json, add wrangler deps
#   7. Generate DKIM + write MailChannels DNS records
#   8. Render DEPLOY.md from template
#
# Does NOT push, deploy, or set secrets — that's a manual review step.
#
# Required env vars (or .env file in template root):
#   CLOUDFLARE_API_TOKEN        Zone:DNS:Edit
#   MAILCHANNELS_ACCOUNT_ID     defaults to foundrywavestudio
#
# Usage:
#   migrate-lovable.sh [--project-name <cf-project>] \
#                      <repo-path> <domain> <admin-email> "<Site Name>"
#
# The Cloudflare Pages project name defaults to the basename of <repo-path>.
# Override with --project-name when you want a different identifier — e.g.
# campaign sites following the `2026-<office>-<lastname>` convention while
# the GitHub repo keeps its Lovable-generated name.
#
# Example (default project name):
#   migrate-lovable.sh ~/lovable/eugeniathornton eugeniathornton.com \\
#     genethornton@comcast.net "Eugenia Thornton 2026"
#   # → Cloudflare project: eugeniathornton
#
# Example (custom project name):
#   migrate-lovable.sh --project-name 2026-kdeed-thornton \\
#     ~/lovable/eugeniathornton eugeniathornton.com \\
#     genethornton@comcast.net "Eugenia Thornton 2026"
#   # → Cloudflare project: 2026-kdeed-thornton

set -euo pipefail

usage() {
  cat >&2 <<EOF
Usage: $0 [--project-name <cf-project>] <repo-path> <domain> <admin-email> "<Site Name>"

  --project-name <name>   Cloudflare Pages project name. Defaults to basename
                          of <repo-path>. Use this to give campaign sites
                          their own naming convention (e.g. 2026-kdeed-thornton)
                          while keeping the repo's original Lovable name.

Example:
  $0 --project-name 2026-kdeed-thornton ~/lovable/eugeniathornton \\
     eugeniathornton.com genethornton@comcast.net "Eugenia Thornton 2026"
EOF
}

PROJECT_NAME_OVERRIDE=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --project-name)
      [[ $# -ge 2 ]] || { echo "Error: --project-name requires a value" >&2; usage; exit 2; }
      PROJECT_NAME_OVERRIDE="$2"
      shift 2
      ;;
    --project-name=*)
      PROJECT_NAME_OVERRIDE="${1#*=}"
      shift
      ;;
    -h|--help)
      usage; exit 0
      ;;
    --)
      shift; break
      ;;
    -*)
      echo "Error: unknown flag $1" >&2; usage; exit 2
      ;;
    *)
      break
      ;;
  esac
done

REPO_PATH="${1:-}"
DOMAIN="${2:-}"
ADMIN_EMAIL="${3:-}"
SITE_NAME="${4:-}"

if [[ -z "$REPO_PATH" || -z "$DOMAIN" || -z "$ADMIN_EMAIL" || -z "$SITE_NAME" ]]; then
  usage
  exit 2
fi

TEMPLATE_DIR="$(cd "$(dirname "$0")/.." && pwd)"
SECRETS_BASE="${SECRETS_BASE:-$HOME/foundrywave-cf/secrets}"
REPO_BASENAME=$(basename "$REPO_PATH")
PROJECT_NAME="${PROJECT_NAME_OVERRIDE:-$REPO_BASENAME}"
# Secrets dir is keyed by the GitHub repo name so it stays stable even if the
# Cloudflare project gets renamed later.
SECRETS_DIR="$SECRETS_BASE/$REPO_BASENAME"
# SENDER_DOMAIN is resolved after the MailChannels DNS step — it picks the
# apex when an existing MailChannels setup is detected there, otherwise the
# notify.<domain> subdomain. Placeholder echoed below is the likely outcome.
SITE_URL="https://$DOMAIN"

echo "============================================================"
echo "  CF project:     $PROJECT_NAME$([[ "$PROJECT_NAME" != "$REPO_BASENAME" ]] && echo "  (override; repo basename: $REPO_BASENAME)")"
echo "  Repo:           $REPO_PATH"
echo "  Domain:         $DOMAIN"
echo "  Sender domain:  (detected after DNS step)"
echo "  Admin email:    $ADMIN_EMAIL"
echo "  Site name:      $SITE_NAME"
echo "  Secrets dir:    $SECRETS_DIR"
echo "============================================================"
echo

# 0. Preflight
echo "[0/8] Preflight: checking DNS..."
"$TEMPLATE_DIR/scripts/preflight-dns.sh" "$DOMAIN"

# 0b. MailChannels DNS — runs early so SENDER_DOMAIN is known for wrangler.toml.
# The script detects an existing apex MailChannels setup and reuses it; otherwise
# provisions the notify.<domain> subdomain.
echo "[0b/8] Generating DKIM and writing MailChannels DNS records..."
MC_OUTPUT="$("$TEMPLATE_DIR/scripts/setup-mailchannels-dns.sh" "$DOMAIN" "$SECRETS_DIR" 2>&1 | tee /dev/stderr)"
SENDER_DOMAIN="$(printf '%s\n' "$MC_OUTPUT" | sed -n 's/^sender_domain=//p' | tail -1)"
if [[ -z "$SENDER_DOMAIN" ]]; then
  echo "Error: setup-mailchannels-dns.sh did not report a sender_domain" >&2
  exit 4
fi
SENDER_EMAIL="noreply@$SENDER_DOMAIN"
echo "[0b/8] Sender resolved: $SENDER_EMAIL"

# 1. Branch
echo "[1/8] Creating cloudflare branch..."
cd "$REPO_PATH"
if git rev-parse --verify cloudflare >/dev/null 2>&1; then
  git checkout cloudflare
else
  git checkout -b cloudflare
fi

# 2. Strip supabase
echo "[2/8] Removing supabase artifacts..."
git rm -rf supabase src/integrations 2>/dev/null || true
[[ -f src/pages/Unsubscribe.tsx ]] && git rm src/pages/Unsubscribe.tsx
# Try to remove the unsubscribe route line if it's still present
if grep -q "Unsubscribe" src/App.tsx 2>/dev/null; then
  echo "  ! src/App.tsx still references Unsubscribe — manual cleanup needed"
fi

# 3. Copy template functions + redirects
echo "[3/8] Copying template functions, redirects, headers, perf assets..."
mkdir -p functions
cp -R "$TEMPLATE_DIR/functions/." functions/
mkdir -p public
cp "$TEMPLATE_DIR/public/_redirects" public/_redirects
cp "$TEMPLATE_DIR/public/_headers" public/_headers

# Image-optimization pipeline (PSI: image-delivery-insight, lcp-discovery-insight)
mkdir -p scripts
cp "$TEMPLATE_DIR/scripts/optimize-images.mjs" scripts/optimize-images.mjs

# OptimizedImage React component (PSI: unsized-images, image-delivery-insight)
mkdir -p src/components/ui
cp "$TEMPLATE_DIR/src/components/ui/optimized-image.tsx" src/components/ui/optimized-image.tsx

# 4. Render wrangler.toml from template
echo "[4/8] Rendering wrangler.toml..."
sed \
  -e $'s\x01{{PROJECT_NAME}}\x01'"$PROJECT_NAME"$'\x01g' \
  -e $'s\x01{{SITE_NAME}}\x01'"$SITE_NAME"$'\x01g' \
  -e $'s\x01{{SITE_URL}}\x01'"$SITE_URL"$'\x01g' \
  -e $'s\x01{{SENDER_DOMAIN}}\x01'"$SENDER_DOMAIN"$'\x01g' \
  -e $'s\x01{{SENDER_EMAIL}}\x01'"$SENDER_EMAIL"$'\x01g' \
  -e $'s\x01{{ADMIN_EMAIL}}\x01'"$ADMIN_EMAIL"$'\x01g' \
  "$TEMPLATE_DIR/wrangler.toml.template" > wrangler.toml

# 5. Run codemod
echo "[5/8] Running codemod on src/..."
node "$TEMPLATE_DIR/scripts/lovable-to-cf-codemod.mjs" "$REPO_PATH"

# 5b. Lovable CSS quirk: @import must precede @tailwind directives.
#     Detected via the Cloudflare Pages build warning. Auto-fix here.
if [[ -f "$REPO_PATH/src/index.css" ]]; then
  node -e "
    const fs = require('fs');
    const p = '$REPO_PATH/src/index.css';
    const src = fs.readFileSync(p, 'utf8');
    const importMatch = src.match(/@import\s+url\([^)]+\);/);
    if (!importMatch) process.exit(0);
    const importLine = importMatch[0];
    const before = src.indexOf(importLine);
    const tailwindStart = src.search(/@tailwind\s+\w+;/);
    if (tailwindStart >= 0 && before > tailwindStart) {
      const stripped = src.replace(importLine + (src.includes(importLine + '\n\n') ? '\n\n' : '\n'), '');
      const fixed = importLine + '\n\n' + stripped.replace(/^\s*\n/, '');
      fs.writeFileSync(p, fixed);
      console.log('[css] moved @import above @tailwind directives');
    }
  "
fi

# 6. Update package.json (deps + scripts)
echo "[6/8] Updating package.json (drop supabase, add wrangler/sharp deps, wire perf scripts)..."
node -e "
  const fs = require('fs');
  const path = '$REPO_PATH/package.json';
  const pkg = JSON.parse(fs.readFileSync(path, 'utf8'));

  // Drop Supabase
  if (pkg.dependencies && pkg.dependencies['@supabase/supabase-js']) delete pkg.dependencies['@supabase/supabase-js'];
  // Drop unused recharts if no consumer (PSI: unused-javascript). Manual fallback if grep would be needed.
  // Conservatively leave recharts in place unless a future codemod step removes the chart wrapper.

  // Cloudflare + perf devDeps
  pkg.devDependencies = pkg.devDependencies || {};
  pkg.devDependencies['wrangler'] = pkg.devDependencies['wrangler'] || '^3.90.0';
  pkg.devDependencies['@cloudflare/workers-types'] = pkg.devDependencies['@cloudflare/workers-types'] || '^4.20250520.0';
  pkg.devDependencies['sharp'] = pkg.devDependencies['sharp'] || '^0.33.0';

  // Wire optimize-images into the build (PSI: image-delivery-insight)
  pkg.scripts = pkg.scripts || {};
  if (!pkg.scripts.prebuild) pkg.scripts.prebuild = 'node scripts/optimize-images.mjs';
  if (!pkg.scripts['optimize-images']) pkg.scripts['optimize-images'] = 'node scripts/optimize-images.mjs';

  fs.writeFileSync(path, JSON.stringify(pkg, null, 2) + '\n');
"

# vite.config.ts: enable sourcemaps + manual chunks (PSI: valid-source-maps, unused-javascript)
if [[ -f "$REPO_PATH/vite.config.ts" ]] && ! grep -q "sourcemap: true" "$REPO_PATH/vite.config.ts"; then
  node -e "
    const fs = require('fs');
    const p = '$REPO_PATH/vite.config.ts';
    let src = fs.readFileSync(p, 'utf8');
    // Insert a build block before the closing }))
    const buildBlock = \`  build: {
    sourcemap: true,
    rollupOptions: {
      output: {
        manualChunks: {
          react: ['react', 'react-dom', 'react-router-dom'],
          motion: ['framer-motion'],
        },
      },
    },
  },
\`;
    // Find the last '}));' to insert before
    const insertPoint = src.lastIndexOf('}));');
    if (insertPoint > -1) {
      src = src.slice(0, insertPoint) + buildBlock + src.slice(insertPoint);
      fs.writeFileSync(p, src);
      console.log('[vite] inserted sourcemap + manualChunks build config');
    }
  "
fi

# Drop stale lockfiles so npm picks up the changes
rm -f bun.lock bun.lockb package-lock.json

# 7. (MailChannels DNS already provisioned in step 0b)

# 8. Render DEPLOY.md
echo "[8/8] Rendering DEPLOY.md..."
PUB_KEY=$(openssl rsa -in "$SECRETS_DIR/dkim_private.pem" -pubout 2>/dev/null \
  | grep -v "^-----" | tr -d '\n')

sed \
  -e $'s\x01{{PROJECT_NAME}}\x01'"$PROJECT_NAME"$'\x01g' \
  -e $'s\x01{{SITE_NAME}}\x01'"$SITE_NAME"$'\x01g' \
  -e $'s\x01{{SITE_URL}}\x01'"$SITE_URL"$'\x01g' \
  -e $'s\x01{{DOMAIN}}\x01'"$DOMAIN"$'\x01g' \
  -e $'s\x01{{SENDER_DOMAIN}}\x01'"$SENDER_DOMAIN"$'\x01g' \
  -e $'s\x01{{SENDER_EMAIL}}\x01'"$SENDER_EMAIL"$'\x01g' \
  -e $'s\x01{{ADMIN_EMAIL}}\x01'"$ADMIN_EMAIL"$'\x01g' \
  -e $'s\x01{{DKIM_PUBLIC_KEY}}\x01'"$PUB_KEY"$'\x01g' \
  -e $'s\x01{{SECRETS_DIR}}\x01'"$SECRETS_DIR"$'\x01g' \
  "$TEMPLATE_DIR/DEPLOY.md.template" > DEPLOY.md

cat <<EOF

============================================================
  Migration done for $PROJECT_NAME
============================================================

Manual review:
  • Read DEPLOY.md in $REPO_PATH
  • Eyeball codemod changes:  cd $REPO_PATH && git diff
  • npm install && npm run build  (to verify)
  • Set Pages secrets (see DEPLOY.md section 3)
  • Create Pages project, push branch, deploy

DKIM private key is at:
  $SECRETS_DIR/dkim_private.pem
EOF
