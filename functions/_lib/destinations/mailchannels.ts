// MailChannels Send API — paid Email API (post-2024).
// Endpoint: https://api.mailchannels.net/tx/v1/send
// Auth: X-Api-Key header (per-project key)
// DKIM: supplied per-personalization; MailChannels signs at send time.

import type { Env } from "../env";

export interface Address {
  email: string;
  name?: string;
}

export interface SendEmailInput {
  to: Address | Address[];
  replyTo?: Address;
  subject: string;
  text: string;
  html?: string;
}

const ENDPOINT = "https://api.mailchannels.net/tx/v1/send";

export async function sendEmail(env: Env, input: SendEmailInput): Promise<void> {
  const recipients = Array.isArray(input.to) ? input.to : [input.to];
  const selector = env.DKIM_SELECTOR || "mailchannels";

  const body = {
    personalizations: [
      {
        to: recipients,
        dkim_domain: env.SENDER_DOMAIN,
        dkim_selector: selector,
        dkim_private_key: pemToBase64Body(env.DKIM_PRIVATE_KEY),
      },
    ],
    from: { email: env.SENDER_EMAIL, name: env.SITE_NAME },
    ...(input.replyTo ? { reply_to: input.replyTo } : {}),
    subject: input.subject,
    content: [
      { type: "text/plain", value: input.text },
      ...(input.html ? [{ type: "text/html", value: input.html }] : []),
    ],
  };

  const res = await fetch(ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Api-Key": env.MAILCHANNELS_API_KEY,
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`MailChannels send failed: ${res.status} ${text}`);
  }

  // A 202 does NOT mean delivered. MailChannels accepts the request and reports
  // per-recipient outcomes in results[]; trusting res.ok alone records a bounce
  // as a success and silently loses the submission.
  const raw = await res.text().catch(() => "");
  if (!raw) return;

  let payload: MailChannelsResponse;
  try {
    payload = JSON.parse(raw) as MailChannelsResponse;
  } catch {
    // Accepted with a body we cannot parse — not worth failing the submission.
    console.warn("MailChannels returned an unparseable body:", raw.slice(0, 200));
    return;
  }

  const results = payload.results;
  if (!Array.isArray(results) || results.length === 0) return;

  const failed = results.filter((r) => !isDelivered(r));
  if (failed.length === 0) return;

  const detail = failed
    .map((r) => `${r.recipient ?? "?"}: ${r.status ?? "unknown"}${r.reason ? ` (${r.reason})` : ""}`)
    .join("; ");

  // Throw only when nothing got through. On a partial failure at least one
  // recipient has the submission, so failing the request would just make the
  // sender resubmit and duplicate any downstream CRM record.
  if (failed.length === results.length) {
    throw new Error(`MailChannels delivered to no recipients — ${detail}`);
  }
  console.error(`MailChannels partial delivery failure — ${detail}`);
}

interface MailChannelsResult {
  recipient?: string;
  status?: string;
  reason?: string;
}

interface MailChannelsResponse {
  results?: MailChannelsResult[];
}

/** Treat anything that is not an explicit success as a failure. */
function isDelivered(result: MailChannelsResult): boolean {
  const status = (result.status ?? "").toLowerCase();
  return status === "sent" || status === "delivered" || status === "queued" || status === "accepted";
}

function pemToBase64Body(key: string): string {
  return key
    .replace(/-----BEGIN [^-]+-----/g, "")
    .replace(/-----END [^-]+-----/g, "")
    .replace(/\s+/g, "");
}
