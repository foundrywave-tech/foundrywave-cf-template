---
name: preflight-dns
description: Verify a domain's NS records point at Cloudflare. Required before any Lovable → Cloudflare migration since Pages and Workers require the zone to be on Cloudflare DNS. Use when the user asks "is this domain on cloudflare", "verify dns", "check nameservers", or before starting any other migration step.
---

# Preflight DNS check

Confirms a domain's authoritative nameservers point at Cloudflare. Halts the migration playbook if not — Pages, Workers, Single Redirects, MailChannels lockdown, and the Cloudflare API helpers all require the zone to be on Cloudflare DNS.

## When to invoke

- Any time the user mentions a new domain in the context of migrating to Cloudflare
- Automatically as Step 0 of `migrate-project`
- As a standalone sanity check before adding alternate domains, configuring MailChannels, etc.

## Steps

1. Ask the user for the domain if not provided.
2. Run the bundled script:
   ```bash
   ${CLAUDE_PLUGIN_ROOT}/scripts/preflight-dns.sh <domain>
   ```
3. Interpret the exit code:
   - **0** — domain is on Cloudflare DNS. Report the NS records and continue.
   - **1** — domain is NOT on Cloudflare. Show the user the Cloudflare onboarding link and stop. Do not attempt to proceed with any migration steps that require Cloudflare control.
   - **2** — lookup error (missing `dig` binary, DNS resolver issue). Surface the underlying error.

## Output

Short structured report:
- Domain checked
- Authoritative NS records returned
- Whether they're Cloudflare (`*.ns.cloudflare.com`)
- Next-step guidance (proceed / migrate DNS to Cloudflare first)

## Notes

- This is a read-only operation. No DNS changes are made.
- If the user's registrar uses a different DNS provider (Route 53, Google Domains DNS, etc.), they need to switch nameservers to Cloudflare first via the dashboard's "Add Site" flow. This typically takes 5-60 minutes to propagate.
