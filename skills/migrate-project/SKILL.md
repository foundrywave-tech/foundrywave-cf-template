---
name: migrate-project
description: Migrate a Lovable project to Cloudflare Pages end-to-end. Replaces the Supabase backend with Pages Functions + MailChannels email + optional Google Sheets logging + optional GoHighLevel CRM sync. Composes preflight-dns, setup-mail-dns, perf-audit, and optionally add-alt-domain. Use when the user says "migrate this lovable project to cloudflare", "convert lovable to pages", "move this site off lovable", "do the full migration", or wants the complete pipeline.
---

# Migrate a Lovable project to Cloudflare Pages

End-to-end migration orchestrator. Composes the other skills in this plugin to do the full pipeline: DNS preflight → repo migration → MailChannels DNS → Cloudflare Pages setup → secrets → deploy → smoke test → PSI optimization → optional alt-domain redirects.

## When to invoke

- User wants to fully migrate a Lovable project to Cloudflare Pages
- User says "migrate", "convert", or "move off Lovable" with a specific project reference
- New project in the Foundrywave 30-site portfolio coming up for migration

## Information to gather up-front

Ask the user (or detect) these before starting any work. Don't proceed past Phase 0 until all are answered:

1. **Lovable repo URL or local path** (e.g. `~/lovable/eugeniathornton` or GitHub URL)
2. **Custom domain** for the site (e.g. `eugeniathornton.com`)
3. **Admin notification email** — where contact + volunteer submissions get sent (e.g. `genethornton@comcast.net`)
4. **Site display name** (for emails / OG / titles, e.g. `Eugenia Thornton 2026`)
5. **Cloudflare project name** — defaults to the repo basename. Override if using a naming convention like `YYYY-<office>-<lastname>` (e.g. `2026-kdeed-thornton`)
6. **Cloudflare account ID** — which account hosts the project (e.g. `My Easy Data` = `408438d550a8dbd63af50b89a8dfed4b`)
7. **MailChannels API key** — per-project, from the foundrywavestudio MailChannels account
8. **Google Sheet** for submission logs (optional — skip if not using)
9. **Google service account JSON path** (required if Sheets enabled)
10. **GoHighLevel PIT + Location ID** (optional — for CRM sync; skip if not using)
11. **Alternate domains** that should 301 to the canonical (optional)

## Required environment variables

- `CLOUDFLARE_API_TOKEN` — with `Zone:DNS:Edit` + `Zone:Single Redirects:Edit`
- `CLOUDFLARE_ACCOUNT_ID` — chosen account
- `MAILCHANNELS_ACCOUNT_ID` — defaults to `foundrywavestudio`
- `PSI_API_KEY` — only needed for the perf-audit phase

Surface missing env vars early. Don't attempt destructive operations against the wrong account.

## Phase-by-phase walkthrough

### Phase 0 — Preflight (use `preflight-dns` skill)

Verify the custom domain is on Cloudflare DNS. If not, halt and direct the user to add it via the Cloudflare onboarding flow.

### Phase 1 — Repo migration

Run the orchestrator script:

```bash
${CLAUDE_PLUGIN_ROOT}/scripts/migrate-lovable.sh \
  [--project-name <cf-project>] \
  <repo-path> \
  <domain> \
  <admin-email> \
  "<Site Name>"
```

This handles:
- Creating the `cloudflare` branch on the repo
- Removing `supabase/`, `src/integrations/supabase/`, `src/pages/Unsubscribe.tsx`
- Copying `functions/`, `public/_redirects`, `public/_headers`, `scripts/optimize-images.mjs`, `src/components/ui/optimized-image.tsx` from the template
- Rendering `wrangler.toml` from the template
- Running the codemod that rewrites `supabase.functions.invoke(...)` → `fetch('/api/...')` and comments out `supabase.from(...).insert(...)` blocks
- Updating `package.json` (drop supabase, add wrangler/sharp/types)
- Inserting `build.sourcemap = true` + `manualChunks` into `vite.config.ts`
- Auto-fixing `src/index.css` `@import` ordering (Lovable's CSS spec violation)
- Generating MailChannels DNS records (uses setup-mail-dns under the hood)
- Rendering `DEPLOY.md` from the template

After this runs, the project is locally ready but **not deployed**.

### Phase 2 — Verify the migration

Eyeball the diff:

```bash
cd <repo-path>
git diff cloudflare~1 cloudflare --stat
git diff cloudflare~1 cloudflare -- src/components/  # spot-check the codemod output
```

Watch for:
- Codemod manual-review items (any `supabase.from(...)` it left in place)
- Any "Learn More" links the SEO audit will flag later
- Removed Unsubscribe route was actually removed from `App.tsx`

Then:

```bash
npm install
npm run build       # runs prebuild: optimize-images
```

A clean build confirms package.json + vite.config.ts changes are syntactically valid.

### Phase 3 — Cloudflare Pages project + secrets

Create the Pages project (or confirm it already exists if user created via dashboard):

```bash
wrangler pages project create <project-name> --production-branch cloudflare
```

Push the 5 required secrets + optional ones, **using `printf` to avoid trailing-newline whitespace issues**:

```bash
printf '%s' "$MAILCHANNELS_API_KEY" | wrangler pages secret put MAILCHANNELS_API_KEY --project-name <project>
cat ~/foundrywave-cf/secrets/<project>/dkim_private.pem | wrangler pages secret put DKIM_PRIVATE_KEY --project-name <project>
# Optional: Sheets
cat <service-account.json> | wrangler pages secret put GOOGLE_SERVICE_ACCOUNT_JSON --project-name <project>
printf '%s' "$SHEET_ID" | wrangler pages secret put SHEET_ID_CONTACT --project-name <project>
printf '%s' "$SHEET_ID" | wrangler pages secret put SHEET_ID_VOLUNTEER --project-name <project>
# Optional: GoHighLevel
printf '%s' "$GHL_PIT" | wrangler pages secret put GHL_PIT --project-name <project>
printf '%s' "$GHL_LOCATION_ID" | wrangler pages secret put GHL_LOCATION_ID --project-name <project>
```

### Phase 4 — First deploy

Deploy directly via wrangler the first time (don't wait for Git webhook):

```bash
wrangler pages deploy dist --project-name <project> --branch cloudflare --commit-dirty=true
```

### Phase 5 — Smoke test

Confirm both endpoints work:

```bash
curl -sS -X POST https://<deploy-url>/api/contact \
  -H "Content-Type: application/json" \
  -d '{"name":"Smoke","email":"<admin-email>","message":"verify"}' \
  -w "\nHTTP %{http_code}\n"

curl -sS -X POST https://<deploy-url>/api/volunteer \
  -H "Content-Type: application/json" \
  -d '{"name":"Smoke","email":"<admin-email>","phone":"555","interests":["Phone banking"]}' \
  -w "\nHTTP %{http_code}\n"
```

Both should return `{"ok":true}` and 200. If 502 with "Could not send", the most common causes (in order):
1. **Just-added secret isn't bound to existing deploy** — push an empty commit OR redeploy via `wrangler pages deploy dist` to rewire bindings
2. **MailChannels DNS not yet propagated** — wait 5 min and retry
3. **Wrong MailChannels API key value** (whitespace, wrong project key)

Verify the notification email arrives at the admin inbox + sheet row appears (if Sheets enabled).

### Phase 6 — Custom domain swap

In Pages dashboard → project → Custom domains:
- Add `<domain>` (apex)
- Add `www.<domain>`

Cloudflare will offer to update DNS automatically — accept. Within a few minutes, https://<domain> serves from Pages.

### Phase 7 — Perf optimization (use `perf-audit` skill)

Run the PSI audit + apply standard fixes. Target: mobile 70+, desktop 95+, all other categories 100.

### Phase 8 — Alternate domains (optional, use `add-alt-domain` skill)

If the campaign owns other domains that should 301 to the canonical, set them up via `add-alt-domain` for each.

### Phase 9 — Canonical fix

Verify `index.html`'s canonical, OG, twitter, JSON-LD all point to the apex (the served URL) and NOT to `www`. Lovable defaults to www but Pages typically redirects www → apex, so the canonical should match the served URL.

```bash
sed -i.bak 's|https://www\.<domain>|https://<domain>|g' index.html public/sitemap.xml
rm index.html.bak public/sitemap.xml.bak
```

Also drop any leftover Supabase preconnects from `index.html` if the codemod missed them.

### Phase 10 — Cleanup + handoff

- Commit + push the `cloudflare` branch
- Open a PR against `main` documenting the migration
- Pause (don't delete) the Lovable project for ~2 weeks as a fallback
- Rotate the MailChannels API key if it was ever pasted in chat
- Note: `*.lovable.app` URLs still work until the Lovable project is deleted

## Known gotchas to flag during the run

These came out of the eugeniathornton migration. The skill should proactively call them out:

1. **`x-robots-tag: noindex` on `*.pages.dev`** — SEO audits against the preview URL show 61. Auto-resolves on custom domain. Don't waste time fixing.
2. **Adding a brand-new secret requires redeploy** — Pages won't auto-rebind existing deployments. Updating an existing secret's value via CLI usually does propagate; via dashboard UI does NOT propagate (always redeploy after dashboard secret rotations).
3. **MailChannels API key pasted into chat = compromised** — rotate after every migration session.
4. **CF Git webhook can lag** — if a `git push` doesn't trigger a deploy within ~2 min, fall back to `wrangler pages deploy dist`.
5. **CSS @import order** — Lovable puts `@import url(fonts)` after `@tailwind`, violating the spec. Migration script auto-fixes this.
6. **Hero image is the LCP element** — Lovable's framer-motion wrapper with `initial: opacity 0` adds ~2s of "element render delay." perf-audit removes it.
7. **`recharts` is unused** — `src/components/ui/chart.tsx` ships in every Lovable scaffold but typically has zero consumers. Removing both saves ~70 KB.

## Output

A migration report with:
- Repo + domain + Cloudflare project IDs
- All 5+ secret names confirmed set
- Smoke test results
- PSI before/after scores
- Any deferred items + rationale
- Pending follow-ups (key rotation, Lovable project deletion timer, etc.)
