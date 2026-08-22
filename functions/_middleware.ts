// Root middleware: owns canonical URLs for every request Pages serves.
//
// Pages Functions run BEFORE static assets, so unlike Workers Static Assets
// (which needs assets.run_worker_first to avoid being bypassed for "/") this
// sees every request without extra configuration.
//
// The host/scheme half of this duplicates what a Cloudflare Redirect Rule
// currently does at the edge. That is deliberate and temporary: deploy this
// first, verify www and http still resolve in one hop, THEN delete the edge
// rule. Both directions are idempotent, so having both live is safe — the rule
// fires first and the middleware then finds nothing to do.

import {
  decorateHtml,
  resolveCanonicalRedirect,
} from "./_lib/canonical";

export const onRequest: PagesFunction = async (context) => {
  const { request, next } = context;
  const url = new URL(request.url);

  // Never touch the form endpoints — they live under functions/api/ and a 301
  // on POST would drop the body.
  if (url.pathname.startsWith("/api/")) return next();

  if (request.method === "GET" || request.method === "HEAD") {
    const target = resolveCanonicalRedirect(url);
    if (target) return Response.redirect(target, 301);
  }

  return decorateHtml(await next(), url);
};
