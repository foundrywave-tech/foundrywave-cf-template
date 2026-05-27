import type { Env } from "../_lib/env";
import { parseContact, escapeHtml, splitName } from "../_lib/validate";
import { corsHeaders, jsonResponse } from "../_lib/cors";
import { dispatch } from "../_lib/pipeline";

export const onRequestOptions: PagesFunction<Env> = ({ request, env }) =>
  new Response(null, { status: 204, headers: corsHeaders(request.headers.get("Origin"), env.SITE_URL) });

export const onRequestPost: PagesFunction<Env> = async ({ request, env, waitUntil }) => {
  const cors = corsHeaders(request.headers.get("Origin"), env.SITE_URL);

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON" }, 400, cors);
  }

  const parsed = parseContact(body);
  if (!parsed.ok) return jsonResponse({ error: parsed.error }, 400, cors);
  const { name, email, phone, message } = parsed.value;
  const submittedAt = new Date().toISOString();
  const { firstName, lastName } = splitName(name);

  const result = await dispatch(env, { waitUntil }, {
    notification: {
      to: { email: env.ADMIN_EMAIL },
      replyTo: { email, name },
      subject: `[${env.SITE_NAME}] New contact: ${name}`,
      text:
`New contact message from ${env.SITE_NAME}

Name:    ${name}
Email:   ${email}
Phone:   ${phone ?? "(not provided)"}
Sent at: ${submittedAt}

Message:
${message}
`,
      html:
`<p><strong>New contact message</strong> from ${escapeHtml(env.SITE_NAME)}</p>
<table cellpadding="6" style="border-collapse:collapse;">
  <tr><td><strong>Name</strong></td><td>${escapeHtml(name)}</td></tr>
  <tr><td><strong>Email</strong></td><td><a href="mailto:${escapeHtml(email)}">${escapeHtml(email)}</a></td></tr>
  <tr><td><strong>Phone</strong></td><td>${escapeHtml(phone ?? "(not provided)")}</td></tr>
  <tr><td><strong>Sent</strong></td><td>${escapeHtml(submittedAt)}</td></tr>
</table>
<p><strong>Message:</strong></p>
<blockquote style="border-left:3px solid #ccc;padding-left:12px;white-space:pre-wrap;">${escapeHtml(message)}</blockquote>`,
    },
    sheet: {
      sheetId: env.SHEET_ID_CONTACT,
      tab: "contact",
      row: [submittedAt, name, email, phone ?? "", message],
    },
    ghl: {
      contact: {
        firstName,
        lastName,
        email,
        phone,
        source: `${env.SITE_NAME} contact form`,
        customFields: { last_message: message },
      },
      extraTags: ["website-contact"],
    },
  });

  if (!result.ok) return jsonResponse({ error: result.error }, 502, cors);
  return jsonResponse({ ok: true }, 200, cors);
};
