---
name: perf-audit
description: Run a PageSpeed Insights audit (mobile + desktop), parse all flagged audits, and apply the standard Lovable → Cloudflare performance fixes (image optimization, LCP preload, render-blocking fonts, unused JS, cache headers). Re-audits after each batch. Use when the user asks "audit psi", "run pagespeed", "fix lighthouse issues", "improve performance", "check perf score", or wants to optimize a recently migrated site.
---

# PSI audit + Lovable-pattern perf fixes

Runs Google PageSpeed Insights against a URL, surfaces every actionable Lighthouse audit, and applies the fixes we've encoded as Lovable-to-Cloudflare standards. Validated against eugeniathornton.com: mobile 67→74, desktop 52→99, SEO 61→100.

## When to invoke

- After completing a Lovable → Cloudflare migration to baseline + optimize
- When a user shares a PSI report URL or asks about a specific score
- After any major content change to a migrated site
- As Step 9 of `migrate-project`

## Prerequisites

- [ ] `PSI_API_KEY` exported (or pasted by user). Create at https://console.cloud.google.com/apis/credentials, restrict to PageSpeed Insights API
- [ ] Cloudflare Pages deploy exists at a stable URL
- [ ] User confirms which URL to audit:
  - Production URL (custom domain) is preferred — `*.pages.dev` URLs get artificial SEO penalty from `x-robots-tag: noindex`
  - For pre-domain-swap projects, audit the unique deploy URL but mention the noindex caveat

## Steps

### 1. Baseline audit

```bash
URL="https://<project-domain>/"
ENCODED=$(printf '%s' "$URL" | jq -sRr @uri)

for strategy in mobile desktop; do
  curl -fsS "https://www.googleapis.com/pagespeedonline/v5/runPagespeed?url=$ENCODED&strategy=$strategy&category=performance&category=accessibility&category=best-practices&category=seo&key=$PSI_API_KEY" \
    -o "/tmp/psi-$strategy.json"
done
```

Parse and present scores + Core Web Vitals for both strategies. Use `jq` to extract:
- Performance / Accessibility / Best Practices / SEO scores
- LCP, FCP, CLS, TBT, Speed Index

### 2. Categorize failed audits

```bash
jq -r '
  .lighthouseResult.audits
  | to_entries
  | map(select(.value.score != null and .value.score < 0.9))
  | sort_by(.value.score)
  | .[]
  | "[\(.value.score | (. * 100 | floor))] \(.key) — \(.value.title) | savings: \(.value.displayValue // "—")"
' /tmp/psi-mobile.json
```

Map each finding to its fix. The standard mapping:

| Audit | Fix | Notes |
|---|---|---|
| `image-delivery-insight` | Add image to `scripts/optimize-images.mjs` MANIFEST, run script, swap `<img>` for `<OptimizedImage>` | Single biggest mobile-LCP win |
| `lcp-discovery-insight` | Add `<link rel="preload" as="image" imagesrcset=...>` to `index.html` for the LCP image | |
| `lcp-breakdown-insight` (element render delay > 1s) | Remove `framer-motion` entrance animation from the LCP element's container | Lovable wraps hero in `<motion.div initial={{opacity:0}}>` — kills LCP |
| `unsized-images` | Add `width` and `height` attributes — automatic via `<OptimizedImage>` | |
| `render-blocking-insight` (fonts) | Move Google Fonts from CSS `@import` to async `<link rel="preload" as="style" onload>` in `index.html` | |
| `unused-javascript` | Delete `src/components/ui/chart.tsx` if no imports + drop `recharts` dep; add `manualChunks` to vite config | |
| `link-text` | Rename generic "Learn More" / "Click here" to descriptive phrases | |
| `cache-insight` | Ensure `public/_headers` long-caches `/assets/*` and `/optimized/*` | |
| `valid-source-maps` | Set `build.sourcemap = true` in vite.config.ts | |
| `is-crawlable` (noindex) on `*.pages.dev` | **Not a fix needed** — auto-resolves on custom domain | |
| `forced-reflow-insight` | Skip — framer-motion internal, not actionable | |
| `network-dependency-tree-insight` | Skip — aggregated diagnostic, not directly fixable | |

### 3. Drill into specific issues

For the LCP element, fetch the breakdown:

```bash
jq '.lighthouseResult.audits["lcp-breakdown-insight"].details.items[0].items[]?' /tmp/psi-mobile.json
```

Look for "Element render delay" — if > 500ms, the LCP element is being held back by JS work (typically framer-motion). Remove animations from the LCP container.

For image delivery:

```bash
jq -r '.lighthouseResult.audits["image-delivery-insight"].details.items[]? | "\(.url) — \(.totalBytes) bytes, waste \(.wastedBytes)"' /tmp/psi-mobile.json
```

Add each oversized image to `scripts/optimize-images.mjs` MANIFEST with the appropriate display width.

### 4. Apply fixes

Apply fixes in priority order. After each batch:

```bash
npm run build
wrangler pages deploy dist --project-name <project> --branch cloudflare --commit-dirty=true
```

Wait ~15 seconds for edge propagation, then re-audit.

### 5. Iterate until plateau

Run PSI again. Stop iterating when:

- Mobile Performance ≥ 70 (good for SPA + framer-motion)
- Desktop Performance ≥ 95
- LCP < 2.5s desktop, < 5s mobile
- All other categories at 100

Further mobile gains beyond ~78 require SSR or removing framer-motion entirely. Not worth it for static campaign sites.

## Known false positives

- **`is-crawlable: noindex` on `*.pages.dev`** — Cloudflare injects this header on preview URLs. Resolves automatically on custom domain.
- **Mobile TTFB > 1s** — lab artifact from PSI's throttled 4G simulation. Real-user TTFB from CF edge is typically 50-200ms.
- **CLS 0.01-0.05 from web fonts** — small, well under the 0.1 "good" threshold. Can address with `font-display: optional` or font-size-adjust but usually not worth it.

## Output

A structured report:

| | Before | After | Δ |
|---|---|---|---|
| Mobile Performance | X | Y | +N |
| Mobile LCP | Xs | Ys | -Ns |
| Desktop Performance | X | Y | +N |
| etc. | | | |

Plus the list of fixes applied and any remaining items deferred (with rationale).
