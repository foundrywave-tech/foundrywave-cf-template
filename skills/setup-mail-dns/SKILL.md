---
name: setup-mail-dns
description: Generate DKIM keys and write SPF, lockdown, and DKIM DNS records on the notify subdomain of a project's domain so MailChannels can send transactional email. Use when the user asks "set up mailchannels", "configure email dns", "set up transactional email" for a Cloudflare-hosted site, or as part of a Lovable → Cloudflare migration.
---

# Set up MailChannels DNS

Generates a 2048-bit DKIM keypair and writes three TXT records on `notify.<domain>` via the Cloudflare API. Saves the private key to disk at mode 600 for later upload as a Worker secret.

## When to invoke

- A new Lovable project's `notify.<domain>` is delegated to Lovable nameservers and needs to be reclaimed for MailChannels
- A fresh project just had its custom domain added to Cloudflare and needs outbound mail capability
- Automatically as Step 7 of `migrate-project`

## Prerequisites

Before running, verify:

- [ ] `preflight-dns` passes for the domain
- [ ] `CLOUDFLARE_API_TOKEN` is exported with **Zone → DNS → Edit** scope on the target zone
- [ ] `MAILCHANNELS_ACCOUNT_ID` is set (defaults to `foundrywavestudio`)
- [ ] User has `openssl` installed

If any are missing, surface specific remediation rather than attempting partial work.

## Steps

1. Ask the user for the project's domain (e.g. `example.com`). The script automatically targets the `notify.example.com` subdomain.
2. Choose a secrets output directory — convention is `~/foundrywave-cf/secrets/<project-name>/`.
3. **First handle any existing NS delegation on `notify.<domain>`.** If the subdomain is delegated to Lovable (`ns3.lovable.cloud`, `ns4.lovable.cloud`), the script will detect and remove those records — NS delegation overrides TXT records, so MailChannels DNS won't work until that's gone.
4. Run:
   ```bash
   ${CLAUDE_PLUGIN_ROOT}/scripts/setup-mailchannels-dns.sh <domain> <secrets-dir>
   ```
5. Report back:
   - Path to the generated DKIM private key (will be loaded as `DKIM_PRIVATE_KEY` Worker secret later)
   - The three TXT records that were written (SPF, lockdown, DKIM)
6. Optionally verify with the MailChannels check-domain endpoint:
   ```bash
   curl -X POST https://api.mailchannels.net/tx/v1/check-domain \
     -H "X-Api-Key: $MAILCHANNELS_API_KEY" \
     -H "Content-Type: application/json" \
     -d '{"identity": "notify.<domain>"}'
   ```

## What gets written

| Record | Purpose |
|---|---|
| `notify.<domain>` TXT `v=spf1 include:relay.mailchannels.net ~all` | SPF |
| `_mailchannels.notify.<domain>` TXT `v=mc1 auth=<account>` | Lockdown — prevents other accounts from sending as your domain |
| `mailchannels._domainkey.notify.<domain>` TXT `v=DKIM1; k=rsa; p=<pubkey>` | DKIM public key |

## Output

- DKIM private key written to `<secrets-dir>/dkim_private.pem` (mode 600, never committed)
- Confirmation that all three TXT records were created/updated
- Next-step reminder: load the private key into the Pages project via `wrangler pages secret put DKIM_PRIVATE_KEY`

## Notes

- The DKIM private key stays on disk and gets loaded into Pages as a Worker secret. It is never referenced in the repo and is `.gitignore`d.
- The apex domain's SPF, MX, and DMARC records are intentionally NOT touched — only the `notify` subdomain. This prevents collisions with the user's existing mailbox host.
