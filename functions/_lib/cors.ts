// Same-origin only — these endpoints are called from our own Pages site,
// so we don't need permissive CORS. Tight allowlist keeps random scrapers off.

export function corsHeaders(origin: string | null, siteUrl: string): HeadersInit {
  const allowed = new Set([
    siteUrl,
    siteUrl.replace(/\/$/, ""),
    "http://localhost:5173",
    "http://localhost:8788",
  ]);
  const allow = origin && allowed.has(origin) ? origin : siteUrl;
  return {
    "Access-Control-Allow-Origin": allow,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type",
    "Vary": "Origin",
  };
}

export function jsonResponse(body: unknown, status = 200, extraHeaders: HeadersInit = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...extraHeaders },
  });
}
