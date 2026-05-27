// OptimizedImage — thin wrapper around <picture> that renders a WebP source
// with a JPEG fallback at 1x + 2x widths. Intentionally explicit: callers pass
// each variant as an imported asset so Vite can fingerprint + bundle them.
//
// For LCP-critical images pass `priority={true}` — this disables lazy loading
// and sets `fetchpriority="high"`. Pair with a `<link rel="preload" as="image">`
// in index.html for full effect.

import type { ImgHTMLAttributes } from "react";

interface OptimizedImageProps extends Omit<ImgHTMLAttributes<HTMLImageElement>, "src" | "srcSet" | "loading"> {
  jpg1x: string;
  jpg2x: string;
  webp1x: string;
  webp2x: string;
  width: number;   // intrinsic pixel width of the 1x JPG
  height: number;  // intrinsic pixel height of the 1x JPG
  alt: string;
  /** Set true for the LCP image. Disables lazy loading, adds fetchpriority. */
  priority?: boolean;
  /** Optional sizes attr — default is the 1x width as 100vw fallback */
  sizes?: string;
}

export function OptimizedImage({
  jpg1x,
  jpg2x,
  webp1x,
  webp2x,
  width,
  height,
  alt,
  priority = false,
  sizes,
  ...imgProps
}: OptimizedImageProps) {
  return (
    <picture>
      <source
        type="image/webp"
        srcSet={`${webp1x} 1x, ${webp2x} 2x`}
        sizes={sizes}
      />
      <source
        type="image/jpeg"
        srcSet={`${jpg1x} 1x, ${jpg2x} 2x`}
        sizes={sizes}
      />
      <img
        src={jpg1x}
        alt={alt}
        width={width}
        height={height}
        loading={priority ? "eager" : "lazy"}
        decoding={priority ? "sync" : "async"}
        {...(priority ? { fetchPriority: "high" as const } : { fetchPriority: "low" as const })}
        {...imgProps}
      />
    </picture>
  );
}
