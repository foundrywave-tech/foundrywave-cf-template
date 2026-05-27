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

## Maintenance

- DKIM keys live forever in `~/lovable/secrets/<project>/`. Mode 600. Never committed.
- MailChannels API keys are per-project; rotate any key that's ever been shared
- Service account JSON: one shared across foundrywave-tech projects; Sheet ACLs control access
- GHL PITs are per-location; rotate via GHL admin if compromised
