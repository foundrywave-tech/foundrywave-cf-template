// Lightweight payload validators. No zod dependency — saves ~30KB in the bundle
// for schemas this small. Each parser returns either { ok: true, value } or
// { ok: false, error }.

export type Result<T> = { ok: true; value: T } | { ok: false; error: string };

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function clamp(s: unknown, max: number): string | null {
  if (typeof s !== "string") return null;
  const trimmed = s.trim();
  if (!trimmed || trimmed.length > max) return null;
  return trimmed;
}

export interface ContactPayload {
  name: string;
  email: string;
  phone: string | null;
  message: string;
}

export function parseContact(body: unknown): Result<ContactPayload> {
  if (!body || typeof body !== "object") return { ok: false, error: "Invalid body" };
  const b = body as Record<string, unknown>;
  const name = clamp(b.name, 100);
  const email = clamp(b.email, 255);
  const phoneRaw = typeof b.phone === "string" ? b.phone.trim() : "";
  const phone = phoneRaw ? phoneRaw.slice(0, 50) : null;
  const message = clamp(b.message, 2000);
  if (!name) return { ok: false, error: "Name is required" };
  if (!email || !EMAIL_RE.test(email)) return { ok: false, error: "Valid email is required" };
  if (!message) return { ok: false, error: "Message is required" };
  return { ok: true, value: { name, email, phone, message } };
}

export interface VolunteerPayload {
  name: string;
  email: string;
  phone: string | null;
  interests: string[];
}

export function parseVolunteer(body: unknown): Result<VolunteerPayload> {
  if (!body || typeof body !== "object") return { ok: false, error: "Invalid body" };
  const b = body as Record<string, unknown>;
  const name = clamp(b.name, 100);
  const email = clamp(b.email, 255);
  const phoneRaw = typeof b.phone === "string" ? b.phone.trim() : "";
  const phone = phoneRaw ? phoneRaw.slice(0, 50) : null;
  const interestsRaw = Array.isArray(b.interests) ? b.interests : [];
  const interests = interestsRaw
    .filter((i): i is string => typeof i === "string")
    .map((i) => i.trim())
    .filter((i) => i.length > 0 && i.length <= 100)
    .slice(0, 20);
  if (!name) return { ok: false, error: "Name is required" };
  if (!email || !EMAIL_RE.test(email)) return { ok: false, error: "Valid email is required" };
  return { ok: true, value: { name, email, phone, interests } };
}

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function splitName(full: string): { firstName: string; lastName: string } {
  const parts = full.trim().split(/\s+/);
  if (parts.length === 0) return { firstName: "", lastName: "" };
  if (parts.length === 1) return { firstName: parts[0], lastName: "" };
  return { firstName: parts[0], lastName: parts.slice(1).join(" ") };
}
