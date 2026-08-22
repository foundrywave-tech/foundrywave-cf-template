// PLACEHOLDER — overwritten by scripts/extract-routes.mjs at build time in a
// real project. Empty arrays make shouldServe404() fail open (never 404), so a
// project that forgets to wire the prebuild hook degrades to today's behaviour
// rather than 404-ing every URL.
export const STATIC_ROUTES: readonly string[] = [];
export const DYNAMIC_ROUTE_PATTERNS: readonly string[] = [];
const DYNAMIC = DYNAMIC_ROUTE_PATTERNS.map((p) => new RegExp(p));
export function isKnownRoute(pathname: string): boolean {
  if (STATIC_ROUTES.includes(pathname)) return true;
  return DYNAMIC.some((re) => re.test(pathname));
}
