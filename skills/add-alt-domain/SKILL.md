---
name: add-alt-domain
description: Add an alternate domain that 301-redirects to the canonical at Cloudflare's edge. Use when the user says "redirect domain X to Y", "alternate domain for SEO", "point this domain at the canonical", "add a second domain", or owns multiple domains for a campaign that should all funnel to one canonical URL. Preserves SEO equity by NEVER serving content from the alt — only edge-level 301.
---

# Add an alternate domain (301 → canonical)

Points an alternate domain at the canonical via a Cloudflare Single Redirect rule. The alt domain never reaches the Pages project, so there's no duplicate-content risk. Path and query string are preserved exactly.

## When to invoke

- User has multiple domains for the same campaign (`example.com` + `example.org` + `vote-x.com`)
- User wants `domain-a.com` to redirect to `domain-b.com` while keeping all SEO juice on `domain-b.com`
- Domain consolidation after a campaign rebrand
- Adding a vanity / radio-friendly domain that points at the official site

## What this does NOT do

- Does NOT add the alt domain as a custom domain on the Pages project (that would serve content from both, splitting SEO equity)
- Does NOT touch mail records (MX/IMAP/SMTP/POP) on the alt — only apex + www
- Does NOT modify the canonical site's content or DNS

## Prerequisites

- [ ] Alt domain is on Cloudflare DNS (run `preflight-dns` against it first)
- [ ] `CLOUDFLARE_API_TOKEN` exported with:
  - **Zone → DNS → Edit** (for the placeholder A records)
  - **Zone → Single Redirects → Edit** (for the redirect ruleset)

Both scopes are required. A token with only DNS:Edit will fail at step 4 with a 403.

## Steps

1. Confirm with the user:
   - Alternate domain (the one to be redirected, e.g. `genethornton.biz`)
   - Canonical domain (the destination, e.g. `eugeniathornton.com`)
2. Run preflight on the **alt** domain:
   ```bash
   ${CLAUDE_PLUGIN_ROOT}/scripts/preflight-dns.sh <alt-domain>
   ```
3. Run the alt-domain setup:
   ```bash
   ${CLAUDE_PLUGIN_ROOT}/scripts/setup-alternate-domain.sh <alt-domain> <canonical-domain>
   ```
4. Verify end-to-end:
   ```bash
   curl -sI https://<alt-domain>/                 # → 301 to https://<canonical>/
   curl -sI https://www.<alt-domain>/foo?a=1      # → 301 to https://<canonical>/foo?a=1
   ```
5. Both should show:
   - Single `HTTP/2 301`
   - `location:` pointing at the canonical with path + query preserved
   - `server: cloudflare`

## How it works

The script performs four operations on the alt domain's Cloudflare zone:

1. **Removes stale A records** that point at Lovable hosting (`185.158.x.x`)
2. **Adds proxied A records** for apex + www pointing at `192.0.2.1` (RFC-5737 reserved IP). The IP doesn't matter — Cloudflare intercepts the proxied request at its edge before any forwarding.
3. **Replaces the zone's `http_request_dynamic_redirect` ruleset** with a single rule:
   - Expression: `(http.host eq "<alt>") or (http.host eq "www.<alt>")`
   - Action: 301 redirect, target URL `concat("https://<canonical>", http.request.uri)`
4. **Verifies** with `curl -sI`

## Notes

- Subdomains under the alt that aren't apex or www (like `mail.<alt>`) are NOT redirected. Their existing DNS records (MX, A, CNAME) stay intact. This preserves email delivery to the alt domain's mailboxes.
- The wildcard `*.<alt>` CNAME (often pointing at old hosting providers like Homestead, Wix, etc.) is left alone — flag this to the user as cruft they may want to clean up separately, but don't remove without confirmation.
- The redirect uses `http.request.uri`, which already includes both path AND query — `preserve_query_string` is set to `false` because the URI already contains everything.
- Single 301 hop. No `www → apex → canonical` chain. Search engines transfer ranking signals cleanly.
