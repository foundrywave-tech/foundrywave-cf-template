// GoHighLevel — upsert contact + add tag.
// Auth: Private Integration Token (PIT), location-scoped.
//
// API base: https://services.leadconnectorhq.com
// Required headers: Authorization, Version, Content-Type.
// Docs: https://highlevel.stoplight.io/docs/integrations/

import type { Env } from "../env";

const API_BASE = "https://services.leadconnectorhq.com";

export interface GhlContactInput {
  firstName: string;
  lastName: string;
  email: string;
  phone?: string | null;
  source?: string;            // e.g. "website-contact" / "website-volunteer"
  customFields?: Record<string, string | string[]>;
}

interface UpsertResponse {
  contact?: { id?: string };
  id?: string;
  new?: boolean;
}

export async function upsertContact(env: Env, input: GhlContactInput): Promise<string> {
  if (!env.GHL_PIT || !env.GHL_LOCATION_ID) throw new Error("GHL_PIT or GHL_LOCATION_ID not set");
  const version = env.GHL_API_VERSION || "2021-07-28";

  const body: Record<string, unknown> = {
    locationId: env.GHL_LOCATION_ID,
    email: input.email,
    firstName: input.firstName,
    lastName: input.lastName,
    ...(input.phone ? { phone: input.phone } : {}),
    ...(input.source ? { source: input.source } : {}),
  };
  if (input.customFields && Object.keys(input.customFields).length > 0) {
    body.customFields = Object.entries(input.customFields).map(([key, value]) => ({
      key,
      field_value: value,
    }));
  }

  const res = await fetch(`${API_BASE}/contacts/upsert`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.GHL_PIT}`,
      Version: version,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`GHL upsert failed: ${res.status} ${text}`);
  }

  const data = (await res.json()) as UpsertResponse;
  const id = data.contact?.id || data.id;
  if (!id) throw new Error("GHL upsert returned no contact id");
  return id;
}

export async function addTags(env: Env, contactId: string, tags: string[]): Promise<void> {
  if (!env.GHL_PIT) throw new Error("GHL_PIT not set");
  if (tags.length === 0) return;
  const version = env.GHL_API_VERSION || "2021-07-28";

  const res = await fetch(`${API_BASE}/contacts/${contactId}/tags`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.GHL_PIT}`,
      Version: version,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({ tags }),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`GHL addTags failed: ${res.status} ${text}`);
  }
}

// Combined: upsert + tag, with project-default tags merged with per-form tags.
export async function upsertAndTag(
  env: Env,
  input: GhlContactInput,
  extraTags: string[] = [],
): Promise<string> {
  const id = await upsertContact(env, input);
  const baseTags = (env.GHL_CONTACT_TAGS || "")
    .split(",")
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
  const tags = Array.from(new Set([...baseTags, ...extraTags]));
  if (tags.length > 0) await addTags(env, id, tags);
  return id;
}
