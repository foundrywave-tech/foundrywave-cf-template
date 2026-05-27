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
}

function pemToBase64Body(key: string): string {
  return key
    .replace(/-----BEGIN [^-]+-----/g, "")
    .replace(/-----END [^-]+-----/g, "")
    .replace(/\s+/g, "");
}
