import type { Env } from "../_lib/env";
import { parseVolunteer, escapeHtml, splitName } from "../_lib/validate";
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

  const parsed = parseVolunteer(body);
  if (!parsed.ok) return jsonResponse({ error: parsed.error }, 400, cors);
  const { name, email, phone, interests } = parsed.value;
  const submittedAt = new Date().toISOString();
  const interestsText = interests.length ? interests.join(", ") : "(none selected)";
  const { firstName, lastName } = splitName(name);

  const result = await dispatch(env, { waitUntil }, {
    notification: {
      to: { email: env.ADMIN_EMAIL },
      replyTo: { email, name },
      subject: `[${env.SITE_NAME}] New volunteer: ${name}`,
      text:
`New volunteer signup from ${env.SITE_NAME}

Name:      ${name}
Email:     ${email}
Phone:     ${phone ?? "(not provided)"}
Interests: ${interestsText}
Sent at:   ${submittedAt}
`,
      html:
`<p><strong>New volunteer signup</strong> from ${escapeHtml(env.SITE_NAME)}</p>
<table cellpadding="6" style="border-collapse:collapse;">
  <tr><td><strong>Name</strong></td><td>${escapeHtml(name)}</td></tr>
  <tr><td><strong>Email</strong></td><td><a href="mailto:${escapeHtml(email)}">${escapeHtml(email)}</a></td></tr>
  <tr><td><strong>Phone</strong></td><td>${escapeHtml(phone ?? "(not provided)")}</td></tr>
  <tr><td><strong>Interests</strong></td><td>${escapeHtml(interestsText)}</td></tr>
  <tr><td><strong>Sent</strong></td><td>${escapeHtml(submittedAt)}</td></tr>
</table>`,
    },
    sheet: {
      sheetId: env.SHEET_ID_VOLUNTEER,
      tab: "volunteer",
      row: [submittedAt, name, email, phone ?? "", interestsText],
    },
    ghl: {
      contact: {
        firstName,
        lastName,
        email,
        phone,
        source: `${env.SITE_NAME} volunteer form`,
        customFields: interests.length ? { volunteer_interests: interests } : undefined,
      },
      extraTags: ["website-volunteer", ...interests.map((i) => `interest:${i.toLowerCase().replace(/\s+/g, "-")}`)],
    },
  });

  if (!result.ok) return jsonResponse({ error: result.error }, 502, cors);
  return jsonResponse({ ok: true }, 200, cors);
};
