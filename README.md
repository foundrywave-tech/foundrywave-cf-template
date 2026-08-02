# foundrywave-cf-template

Reusable Cloudflare Pages backend + Claude Code plugin for migrating Lovable projects off Supabase. Drops into any existing Lovable repo and gives it:

- **Cloudflare Pages** static hosting (no code change to the Vite + React frontend)
- **Pages Functions** for `/api/contact` and `/api/volunteer` endpoints
- **MailChannels** for outbound email (per-project DKIM, owner notifications)
- **Google Sheets** (optional) for submission logging
- **GoHighLevel** (optional, per-location PIT) for CRM upsert + tag

**No database. No queue. No cron.** ~600 lines of backend infra per project.

## What's in the box

```
functions/
  _lib/
    env.ts                     # typed bindings + destination toggles
    cors.ts                    # same-origin guard
    validate.ts                # contact + volunteer parsers
    pipeline.ts                # critical vs best-effort fan-out
    destinations/
      mailchannels.ts          # always required
      sheets.ts                # optional
      ghl.ts                   # optional
  api/
    contact.ts                 # 60-line endpoint
    volunteer.ts               # 60-line endpoint
  tsconfig.json
public/
  _redirects                   # SPA fallback + /api/* passthrough
scripts/
  preflight-dns.sh             # asserts NS = Cloudflare
  setup-mailchannels-dns.sh    # generates DKIM, writes SPF/lockdown/DKIM via CF API
  lovable-to-cf-codemod.mjs    # AST-ish rewrite of supabase.functions.invoke → fetch
  migrate-lovable.sh           # full orchestrator
wrangler.toml.template         # placeholders rendered per project
DEPLOY.md.template             # per-project deploy walkthrough
```

## Install as a Claude Code plugin

This repo doubles as a Claude Code plugin (`foundrywave-cf`) that exposes five skills:

| Skill | Triggers |
|---|---|
| `foundrywave-cf:migrate-project` | "migrate this lovable project to cloudflare", "convert lovable to pages" |
| `foundrywave-cf:preflight-dns` | "is this domain on cloudflare", "verify dns" |
| `foundrywave-cf:setup-mail-dns` | "set up mailchannels", "configure email dns" |
| `foundrywave-cf:add-alt-domain` | "redirect domain X to Y", "alternate domain" |
| `foundrywave-cf:perf-audit` | "audit psi", "run pagespeed", "fix lighthouse" |

Install (one-time, from inside the Claude Code REPL):

```
/plugin marketplace add foundrywave-tech/foundrywave-cf-template
/plugin install foundrywave-cf@foundrywave-cf-template
```

(Claude Code v2.2 or later required. If `claude --version` is older, update first: `npm install -g @anthropic-ai/claude-code`.)

Once installed, any Claude Code session on your machine can invoke the skills by either:
- Natural language matching the trigger phrases above (Claude auto-detects)
- The skill name explicitly (e.g. "use foundrywave-cf:perf-audit on eugeniathornton.com")

To update later when the template repo gets new commits:

```
/plugin marketplace update foundrywave-cf-template
/plugin install foundrywave-cf@foundrywave-cf-template
```

Each skill knows how to invoke the bundled `scripts/*` files via `${CLAUDE_PLUGIN_ROOT}/scripts/...` so paths stay correct regardless of where the plugin is installed.

The plugin composes — `migrate-project` calls `preflight-dns`, `setup-mail-dns`, and `perf-audit` as sub-steps of the full migration pipeline.

## Usage — migrate one Lovable project

```bash
# CLOUDFLARE_API_TOKEN scopes used across the playbook:
#   Zone → DNS → Edit              (migrate-lovable.sh, setup-mailchannels-dns.sh)
#   Zone → Single Redirects → Edit (setup-alternate-domain.sh)
# Apply to "All zones" or scope per-zone — the scripts auto-resolve zone IDs.
export CLOUDFLARE_API_TOKEN=...
export MAILCHANNELS_ACCOUNT_ID=foundrywavestudio   # default

# Clone the Lovable repo if you haven't already
git clone <lovable-repo-url> ~/lovable/<project>
cd ~/lovable/<project>

# Run the migration (creates `cloudflare` branch with all changes)
# Default: Cloudflare project name = basename of repo path
~/lovable/foundrywave-cf-template/scripts/migrate-lovable.sh \
  ~/lovable/<project> \
  <domain> \
  <admin-email> \
  "<Site Name>"

# Override the Cloudflare project name (e.g. for campaign sites that follow
# a 2026-<office>-<lastname> convention while the repo keeps its Lovable name):
~/lovable/foundrywave-cf-template/scripts/migrate-lovable.sh \
  --project-name 2026-kdeed-thornton \
  ~/lovable/eugeniathornton \
  eugeniathornton.com \
  genethornton@comcast.net \
  "Eugenia Thornton 2026"

# Eyeball the diff
git diff cloudflare~1 cloudflare

# Then follow DEPLOY.md (now in the project root)
```

## Design choices

### Why no database?

For campaign / brochure-style sites with low-volume forms, the owner's inbox + a Google Sheet covers the persistence story. Dropping the DB removes:
- pgmq queue tables
- pg_cron scheduled jobs
- pg_net HTTP-from-Postgres
- supabase_vault secrets
- RLS policies
- The entire send-state machine (rate limits, retries, DLQs)

…all of which existed only because the prior architecture pushed an external email API rate-limit problem into Postgres. With MailChannels' paid Email API and a Worker, the rate-limit problem doesn't exist at this volume.

If a project later needs outbound bulk campaigns, *that* project gets D1 + Queues + suppression added back in. The 80% case (campaign sites, marketing sites) doesn't need it.

### Critical vs best-effort destinations

The pipeline tiers destinations:

- **Critical** (`await`, failure → 502): MailChannels owner notification. The owner finding out a submission happened is the only thing the user actually cares about.
- **Best-effort** (`waitUntil`, failure logged): Sheets append, GHL upsert. If Sheets is hiccupping, the form still succeeds and the email still went out.

### Why MailChannels?

- Native fit for Cloudflare Workers (well-documented integration)
- DKIM signing handled in-API (we just provide selector + key)
- Same standard across all 30 projects → one mental model
- Foundrywave's existing operational baseline

### Why presence-based destination toggles?

`if (env.GHL_PIT) ghlEnabled = true` is simpler than separate `ENABLE_GHL` flags. One missing secret can't accidentally enable/disable a destination — it's either configured or it isn't.

## Migration runbook for the other 29 projects

For each Lovable project in the foundrywave workspace:

1. **Prereq audit:** is the domain on Cloudflare DNS? (preflight handles this)
2. **Clone:** `git clone <lovable-github-repo> ~/lovable/<name>`
3. **Decide destinations:** does this project need Sheets logging? GHL sync? (Note in spreadsheet.)
4. **Migrate:** run `migrate-lovable.sh`
5. **Per-destination setup:** create Sheet / get GHL PIT if applicable
6. **Set secrets, deploy, smoke test**
7. **Domain swap:** flip A records from Lovable to Pages
8. **Pause** the Lovable project for 2 weeks before deletion

## PSI performance pass

Lovable's default build hits ~67/52 mobile/desktop in Lighthouse. Following
this checklist gets a typical campaign site to **~74 / ~99**. Every item maps
to a specific Lighthouse audit, so re-running PSI after each batch shows
exactly what moved.

### Image delivery (audits: `image-delivery-insight`, `lcp-discovery-insight`)

Lovable embeds full-resolution photos directly. A 1.6 MB hero rendered into
a 320 px slot is normal — and is usually the LCP element with a 14 s mobile
score. The template ships:

- `scripts/optimize-images.mjs` — sharp-based pre-build script. Reads from
  `src/assets/`, writes WebP + JPEG at 1x and 2x display widths into
  `public/optimized/`. Wired via `prebuild` npm script (so `npm run build`
  runs it automatically).
- `src/components/ui/optimized-image.tsx` — `<picture>` wrapper that takes
  four imports (webp1x, webp2x, jpg1x, jpg2x) + explicit width/height.
  Pass `priority={true}` for the LCP element to disable lazy loading and
  set `fetchpriority="high"`.

Per project:

1. Edit `scripts/optimize-images.mjs` and update the `MANIFEST` array to list
   each source image + its largest display width in the layout.
2. Run `npm run optimize-images` once to generate variants.
3. Replace each `<img src={importedAsset}>` with `<OptimizedImage>` and the
   matching `/optimized/<name>-<width>.{webp,jpg}` paths.
4. Add `<link rel="preload" as="image" imagesrcset=...>` to `index.html` for
   the LCP image (typically the hero portrait).

### LCP render delay from framer-motion (audit: `lcp-breakdown-insight`)

Lovable wraps hero portraits in `<motion.div initial={{ opacity: 0 }}>`. This
literally hides the LCP element until JS animates it in — adding ~2 seconds
of "element render delay" on top of the load time.

Fix: remove the framer-motion wrapper from the container holding the LCP
image (typically `Hero.tsx`). Keep entrance animations on non-LCP elements —
they're fine for stuff that doesn't affect LCP timing.

### Render-blocking Google Fonts (audit: `render-blocking-insight`)

Lovable loads fonts via `@import url('...')` at the top of `src/index.css`.
This makes the CSS bundle render-blocking for ~750 ms on mobile.

Fix: move the font load to `index.html` as an async preload, and remove the
`@import` from CSS:

```html
<link rel="preload" as="style"
  href="https://fonts.googleapis.com/css2?family=..."
  onload="this.onload=null;this.rel='stylesheet'"
/>
<noscript>
  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=..." />
</noscript>
```

### Unused JavaScript (audit: `unused-javascript`)

Lovable scaffolds `src/components/ui/chart.tsx` (a shadcn wrapper around
recharts) even when nothing uses it — ~72 KiB of dead code. The codemod
should grep for `from "@/components/ui/chart"` usages; if zero, delete
`chart.tsx` and remove `recharts` from `package.json`.

The template also adds manualChunks in `vite.config.ts` so react /
framer-motion / app code split into separate bundles, letting the browser
prioritize the smaller initial JS while motion loads in parallel.

### Cache headers (audit: `cache-insight`)

The template's `public/_headers` sets `Cache-Control: immutable, max-age=
31536000` on `/assets/*` (Vite-hashed) and `/optimized/*` (stable names),
and short `must-revalidate` on HTML so deploys propagate immediately.

### Source maps (audit: `valid-source-maps`)

`build.sourcemap = true` in `vite.config.ts`. Source maps are uploaded with
the bundle so Lighthouse can do deeper analysis and devtools can debug
production issues. Browsers only fetch them when devtools is open, so they
don't affect runtime performance.

### Link text (audit: `link-text`)

Lovable often generates "Learn More" or "Click here" link text — fails the
SEO link-text audit. Find and rename to descriptive phrases. Easy `grep`
during review:

```bash
grep -rn "Learn More\|Click here\|Read more" src/components/
```

### `x-robots-tag: noindex` on `*.pages.dev` (audit: `is-crawlable`)

Cloudflare injects this header on preview URLs to prevent indexing. It
auto-resolves the moment you add the custom domain. **Don't chase this
audit on the preview URL** — it'll always fail there.

### Canonical URL — apex vs www

Lovable generates `<link rel="canonical" href="https://www.<domain>/" />` even
though Pages's default custom-domain setup redirects `www` → apex (or vice
versa). The canonical should match the URL that actually serves content.

Fix per project (after deciding which form you want as canonical):

```bash
# Decide canonical form: apex (recommended) or www
# Find every reference in the project
grep -rn "www\.<domain>\|<domain>" index.html public/sitemap.xml src/

# Sed-strip if going apex-canonical
sed -i.bak 's|https://www\.<domain>|https://<domain>|g' \
  index.html public/sitemap.xml
```

Touches `<link rel="canonical">`, `og:url`, `og:image` paths, `twitter:image`,
all JSON-LD `@id`/`url` fields, and the sitemap.

### Alternate domains (301 redirects, not duplicate hosts)

Many campaigns own multiple domains pointing at the same site
(`example.com`, `example.org`, `votefor-x.com`, etc.). Do NOT add them as
custom domains on the Pages project — serving the same content from
multiple hosts splits SEO equity across them.

Instead, 301-redirect every alternate to the canonical at Cloudflare's edge.
The template ships a helper that does all three pieces in one shot:

```bash
export CLOUDFLARE_API_TOKEN=...  # Zone:DNS:Edit + Zone:Single Redirects:Edit

# Alt → Canonical
~/lovable/foundrywave-cf-template/scripts/setup-alternate-domain.sh \
  genethornton.biz eugeniathornton.com
```

What it does:

1. Verifies the alt domain is a Cloudflare zone
2. Deletes any old A records pointing at Lovable hosting (185.158.x.x)
3. Adds proxied placeholder A records on apex + www pointing at
   192.0.2.1 (RFC-5737 reserved IP) so requests reach Cloudflare's edge
4. Replaces the zone's redirect ruleset with a single rule:
   `(http.host eq "alt.tld") or (http.host eq "www.alt.tld")` →
   301 `concat("https://canonical.tld", http.request.uri)`

Verify:

```bash
curl -sI https://genethornton.biz/                # 301 → eugeniathornton.com/
curl -sI https://www.genethornton.biz/thank-you?utm=1  # 301 with path + query
```

A single hop, no chains. Mail and other subdomains (MX/IMAP/SMTP records)
are untouched — only apex and www get redirected.

### Mobile performance ceiling

Mobile Performance plateaus around 74-78 for a SPA with framer-motion +
multiple radix UI primitives, on Lighthouse's 4x-throttled mobile profile.
Past this point, further gains require SSR (TanStack Start, Next.js) or
dropping framer-motion entirely. Not worth it for static campaign sites.

## Known Lovable quirks to fix during migration

Lovable's scaffolding produces a few non-fatal issues that show up in the
Cloudflare Pages build log. None of them break a deploy, but they're worth
fixing once during migration to keep build logs clean.

### CSS `@import` ordering (spec violation)

Lovable puts the Google Fonts `@import` *after* the `@tailwind` directives in
`src/index.css`. The CSS spec requires `@import` to precede everything except
`@charset` and empty `@layer`. The build still succeeds with a warning, but
some browsers may ignore the font import.

**Fix:** in `src/index.css`, move the `@import url('...fonts.googleapis...')`
line above the three `@tailwind` directives:

```css
/* before */
@tailwind base;
@tailwind components;
@tailwind utilities;
@import url('https://fonts.googleapis.com/...');

/* after */
@import url('https://fonts.googleapis.com/...');
@tailwind base;
@tailwind components;
@tailwind utilities;
```

### `_redirects` SPA rule triggers an infinite-loop warning

Pages serves `index.html` automatically for unmatched routes — you don't need
a `/* /index.html 200` rule, and including it causes a build warning that
Pages refuses to honor the rule anyway. The template's `_redirects` keeps
only the `/api/*` rule, which is the one that actually matters.

If you migrate an older project that still has the SPA fallback line, delete
that line. Verify deep links still work (`curl -I https://<project>.pages.dev/any-route`
should return 200 with `text/html`).

### Asset sizes >500 KB

Lovable embeds full-resolution campaign photos directly in `src/assets/`.
The build log will flag any image larger than 500 KB and any JS chunk over
500 KB. For campaign sites, the JS chunk is acceptable (React + framer-motion
+ recharts adds up), but **the hero/portrait images should be compressed**
for LCP / mobile data:

```bash
# install once
brew install pngquant jpegoptim

# run from project root
find src/assets public/images -type f \( -iname '*.jpg' -o -iname '*.jpeg' \) \
  -exec jpegoptim --max=82 --strip-all {} \;
find src/assets public/images -type f -iname '*.png' \
  -exec pngquant --quality=70-90 --force --output {} {} \;
```

Target: under 400 KB per hero image, under 200 KB for portraits.

### npm audit vulnerabilities (mostly dev-only)

`npm install` reports a handful of "moderate" and "high" CVEs. These come
from transitive deps of `wrangler`, `vite`, and `miniflare` — all dev
dependencies that don't ship to the runtime. Safe to ignore for production
but worth running once:

```bash
npm audit              # review
npm update wrangler vite   # bump majors when safe
```

Don't run `npm audit fix --force` — it'll often downgrade wrangler or vite
across major versions and break the build.

### Wrangler version drift between local + CI

The Cloudflare Pages build runner uses whatever wrangler version is bundled
with their build image (3.101.x at time of writing). Locally you may have
3.114.x or higher. Both can build this project successfully; no action
needed unless you hit a feature that requires a newer version. If so, pin
wrangler in `devDependencies` and Pages will use that version instead of the
default.

## Maintenance

- DKIM keys live forever in `~/foundrywave-cf/secrets/<project>/`. Mode 600. Never committed.
- MailChannels API keys are per-project; rotate any key that's ever been shared
- Service account JSON: one shared across foundrywave-tech projects; Sheet ACLs control access
- GHL PITs are per-location; rotate via GHL admin if compromised
