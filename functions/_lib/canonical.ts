// Canonical URL policy. Mirrors the house standard in foundrywave/CLAUDE.md —
// apex over https is canonical: no www, no trailing slash, no plain http, all
// resolved in a SINGLE 301 rather than a hop per layer.
//
// It also owns the <link rel="canonical"> / og:url rewrite. This is a
// client-rendered SPA: every route is served the same index.html, whose
// canonical tag is hardcoded to the homepage, so without this every interior
// page tells crawlers it is a duplicate of the homepage.
//
// Route table comes from routes.generated.ts, derived from the SPA router by
// scripts/extract-routes.mjs. Never hand-edit that file.

import { isKnownRoute, STATIC_ROUTES } from "./routes.generated";

export const CANONICAL_HOST = "example.com";
export const CANONICAL_ORIGIN = `https://${CANONICAL_HOST}`;

/** Strips trailing slashes. "/" stays "/". */
export function normalizePath(pathname: string): string {
  return pathname.replace(/\/+$/, "") || "/";
}

/**
 * Absolute URL to 301 to, or null if the request is already canonical.
 *
 * GET/HEAD only — a 301 on POST drops the request body and breaks the form
 * endpoints under functions/api/.
 *
 * Non-canonical hosts (localhost, *.pages.dev preview builds) keep their own
 * origin and get path normalization only, so dev and preview don't bounce to
 * production.
 */
export function resolveCanonicalRedirect(url: URL): string | null {
  const targetPath = normalizePath(url.pathname);

  const isCanonicalHost =
    url.hostname === CANONICAL_HOST || url.hostname === `www.${CANONICAL_HOST}`;

  if (isCanonicalHost) {
    const needsRedirect =
      url.protocol !== "https:" ||
      url.hostname !== CANONICAL_HOST ||
      targetPath !== url.pathname;
    return needsRedirect
      ? `https://${CANONICAL_HOST}${targetPath}${url.search}`
      : null;
  }

  return targetPath !== url.pathname
    ? `${url.origin}${targetPath}${url.search}`
    : null;
}

/** Self-referencing canonical URL for a path. Query strings are excluded. */
export function canonicalUrlFor(pathname: string): string {
  const p = normalizePath(pathname);
  return p === "/" ? `${CANONICAL_ORIGIN}/` : `${CANONICAL_ORIGIN}${p}`;
}

/**
 * Whether a path should be served with a 404 status.
 *
 * The SPA fallback serves index.html with 200 for any path, so a typo'd URL is
 * otherwise a soft-404 — indexable, and (once the canonical tag is corrected)
 * self-canonicalizing, which would be worse than the bug being fixed.
 *
 * Fail-open: if the generated route table were ever empty, treat every path as
 * known rather than 404 the whole site. scripts/extract-routes.mjs fails the
 * build before that can happen; this is the second line of defence.
 */
export function shouldServe404(pathname: string): boolean {
  if (STATIC_ROUTES.length === 0) return false;
  return !isKnownRoute(normalizePath(pathname));
}

/**
 * Rewrites the SPA shell's hardcoded canonical/og:url to the requested URL and
 * applies the 404 status. Non-HTML responses pass through untouched.
 */
export function decorateHtml(response: Response, url: URL): Response {
  if (!(response.headers.get("content-type") || "").includes("text/html")) {
    return response;
  }

  const pathname = normalizePath(url.pathname);
  const href = canonicalUrlFor(pathname);

  const rewritten = new HTMLRewriter()
    .on('link[rel="canonical"]', {
      element: (el) => {
        el.setAttribute("href", href);
      },
    })
    .on('meta[property="og:url"]', {
      element: (el) => {
        el.setAttribute("content", href);
      },
    })
    .transform(response);

  if (!shouldServe404(pathname)) return rewritten;

  return new Response(rewritten.body, {
    status: 404,
    headers: rewritten.headers,
  });
}
