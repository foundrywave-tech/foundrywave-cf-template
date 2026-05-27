// Bindings for foundrywave-cf-template Pages Functions.
//
// All `_KEY` / `_JSON` / `_PIT` fields are SECRETS — set via:
//   wrangler pages secret put <NAME> --project-name <project>
//
// All other fields are non-secret VARS — set in wrangler.toml [vars].
//
// Destinations are toggled by presence of their secrets:
//   - MailChannels: always required
//   - Sheets:       enabled if SHEET_ID_CONTACT or SHEET_ID_VOLUNTEER set
//   - GHL:          enabled if GHL_PIT set

export interface Env {
  // ── MailChannels (mandatory) ─────────────────────────────────────────────
  MAILCHANNELS_API_KEY: string;
  DKIM_PRIVATE_KEY: string;
  DKIM_SELECTOR?: string;        // default: "mailchannels"

  // ── Google Sheets (optional) ─────────────────────────────────────────────
  GOOGLE_SERVICE_ACCOUNT_JSON?: string;
  SHEET_ID_CONTACT?: string;
  SHEET_ID_VOLUNTEER?: string;

  // ── GoHighLevel (optional, per-location PIT) ─────────────────────────────
  GHL_PIT?: string;              // private integration token
  GHL_LOCATION_ID?: string;
  GHL_CONTACT_TAGS?: string;     // comma-separated, e.g. "website-contact,eugeniathornton-2026"
  GHL_API_VERSION?: string;      // default: "2021-07-28"

  // ── Sender / recipient (non-secret vars) ─────────────────────────────────
  ADMIN_EMAIL: string;           // who gets notifications
  SENDER_DOMAIN: string;         // notify.<project>.com
  SENDER_EMAIL: string;          // noreply@notify.<project>.com
  SITE_NAME: string;             // human-readable
  SITE_URL: string;              // https://<project>.com
}

export function sheetsEnabled(env: Env): boolean {
  return Boolean(env.GOOGLE_SERVICE_ACCOUNT_JSON && (env.SHEET_ID_CONTACT || env.SHEET_ID_VOLUNTEER));
}

export function ghlEnabled(env: Env): boolean {
  return Boolean(env.GHL_PIT && env.GHL_LOCATION_ID);
}
