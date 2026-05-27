# foundrywave-cf-template

Reusable Cloudflare Pages backend for migrating Lovable projects off Supabase. Drops into any existing Lovable repo and gives it:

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

## Usage — migrate one Lovable project

```bash
export CLOUDFLARE_API_TOKEN=...        # Zone:DNS:Edit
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

- DKIM keys live forever in `~/lovable/secrets/<project>/`. Mode 600. Never committed.
- MailChannels API keys are per-project; rotate any key that's ever been shared
- Service account JSON: one shared across foundrywave-tech projects; Sheet ACLs control access
- GHL PITs are per-location; rotate via GHL admin if compromised
