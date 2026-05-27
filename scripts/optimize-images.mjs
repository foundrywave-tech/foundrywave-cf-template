#!/usr/bin/env node
// optimize-images.mjs — pre-build asset optimization.
//
// Reads src/assets/* and writes resized + format-converted variants into
// src/assets/optimized/. Each entry in MANIFEST gets a JPEG and a WebP at
// the configured max width (intrinsic — `<picture>` srcset picks the right
// one for the viewport).
//
// Intentionally simple: one display size per image, both formats. Generates
// roughly what Cloudflare Polish would do at the edge, but baked into the
// build so it works even on `*.pages.dev` previews where Polish isn't active.
//
// To add an image: drop it in src/assets/, add an entry below.

import sharp from "sharp";
import { mkdir, readFile, writeFile, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join, basename } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SRC = join(ROOT, "src/assets");
// Output to public/ so the files are served at stable, predictable URLs
// (essential for the LCP <link rel="preload"> hint in index.html).
const OUT = join(ROOT, "public/optimized");

// Each entry: source filename → max display width in CSS pixels.
// The script generates a 1x and a 2x variant at that width as both JPEG + WebP.
// Pick the width that matches the largest CSS box this image appears in.
const MANIFEST = [
  { src: "gene-hero.jpg",            displayWidth: 384 }, // Hero portrait, w-96 on lg
  { src: "eugenia-podium.jpg",       displayWidth: 640 }, // ProvenLeadership full-width section
  { src: "gene-bio.jpg",             displayWidth: 480 }, // About photo
  { src: "gene-community.jpg",       displayWidth: 480 }, // About secondary
  { src: "levy-court-building.jpeg", displayWidth: 1600 },// Hero background
  { src: "eugenia-dar.png",          displayWidth: 480 }, // About badge
];

const JPEG_QUALITY = 78;
const WEBP_QUALITY = 75;

async function shouldRebuild(srcPath, outPath) {
  if (!existsSync(outPath)) return true;
  const [srcStat, outStat] = await Promise.all([stat(srcPath), stat(outPath)]);
  return srcStat.mtimeMs > outStat.mtimeMs;
}

async function processOne({ src, displayWidth }) {
  const srcPath = join(SRC, src);
  const stem = basename(src, basename(src).match(/\.[^.]+$/)?.[0] || "");

  const widths = [displayWidth, displayWidth * 2];
  const outputs = [];

  for (const w of widths) {
    for (const format of ["jpeg", "webp"]) {
      const ext = format === "jpeg" ? "jpg" : "webp";
      const outName = `${stem}-${w}.${ext}`;
      const outPath = join(OUT, outName);
      outputs.push({ format, width: w, outName, outPath });
    }
  }

  // Skip if all outputs are newer than source
  const upToDate = await Promise.all(outputs.map((o) => shouldRebuild(srcPath, o.outPath).then((b) => !b)));
  if (upToDate.every(Boolean)) {
    console.log(`  ${src}: up-to-date`);
    return;
  }

  const buf = await readFile(srcPath);
  for (const { format, width, outName, outPath } of outputs) {
    const pipeline = sharp(buf).resize({ width, withoutEnlargement: true });
    if (format === "jpeg") pipeline.jpeg({ quality: JPEG_QUALITY, mozjpeg: true });
    else pipeline.webp({ quality: WEBP_QUALITY });
    const out = await pipeline.toBuffer();
    await writeFile(outPath, out);
    console.log(`  ${src} → ${outName} (${(out.length / 1024).toFixed(0)} KB)`);
  }
}

await mkdir(OUT, { recursive: true });
console.log(`Optimizing ${MANIFEST.length} images → ${OUT}`);
for (const entry of MANIFEST) {
  await processOne(entry);
}
console.log("Done.");
