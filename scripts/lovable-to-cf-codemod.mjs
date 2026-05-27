#!/usr/bin/env node
// lovable-to-cf-codemod.mjs — rewrite a Lovable project's frontend to use
// the foundrywave-cf-template /api/* endpoints instead of supabase.functions.
//
// What it does:
//   1. Removes `import { supabase } from "@/integrations/supabase/client";`
//   2. Replaces `supabase.functions.invoke("send-transactional-email", { body: {...} })`
//      with `fetch("/api/<form>", { method: "POST", ... })` where <form> is
//      derived from the template name (`contact-notification` → `contact`).
//   3. Wraps the response in a typical "throw on !res.ok" block.
//   4. Detects any `supabase.from(...)` calls and reports them — these point
//      to project-specific tables that need manual review (usually you can
//      just delete the DB write, since the form data flows through the
//      API endpoint now).
//
// Usage: node lovable-to-cf-codemod.mjs <path-to-lovable-repo>
// Idempotent — safe to run twice.

import { readdir, readFile, writeFile, stat } from "node:fs/promises";
import { join, extname, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = process.argv[2];
if (!ROOT) {
  console.error("Usage: lovable-to-cf-codemod.mjs <path-to-lovable-repo>");
  process.exit(2);
}

const SRC = join(ROOT, "src");
const EXTS = new Set([".ts", ".tsx", ".js", ".jsx"]);
const report = {
  changedFiles: [],
  manualReview: [],
  removedInserts: [],
};

async function walk(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "dist" || entry.name === ".git") continue;
      out.push(...(await walk(p)));
    } else if (EXTS.has(extname(entry.name))) {
      out.push(p);
    }
  }
  return out;
}

// Map Lovable template names → our API endpoint paths
const TEMPLATE_TO_ENDPOINT = {
  "contact-notification": "/api/contact",
  "volunteer-notification": "/api/volunteer",
};

function transform(source, path) {
  let out = source;
  let changed = false;

  // 1. Strip supabase client import
  const importRe = /^\s*import\s+\{\s*supabase\s*\}\s+from\s+["']@\/integrations\/supabase\/client["'];?\s*\n/gm;
  if (importRe.test(out)) {
    out = out.replace(importRe, "");
    changed = true;
  }

  // 2. Drop Lovable's `supabase.from("table").insert({...})` blocks together
  //    with their immediate `if (<err>) throw <err>;` follow-up. Two destructure
  //    shapes appear in Lovable code:
  //      const { error: dbError } = await supabase.from(...).insert(...);
  //      const { error } = await supabase.from(...).insert(...);
  //    We match the destructure + insert + (optional) throw as a single block,
  //    then comment it out so the change is visible in diff review.
  const insertBlockRe = /^([ \t]*)(const\s+\{\s*error(?:\s*:\s*(\w+))?\s*\}\s*=\s*await\s+supabase\.from\(\s*["']([^"']+)["']\s*\)\s*\.insert\([\s\S]*?\)\s*;)\s*\n([ \t]*if\s*\(\s*(\w+)\s*\)\s*throw\s+\6\s*;[ \t]*\n)?/gm;
  out = out.replace(insertBlockRe, (_match, indent, insertStmt, errAlias, tableName, throwLine, _throwVar) => {
    changed = true;
    report.removedInserts.push(`${path}: removed insert into "${tableName}"`);
    const commentedInsert = `${indent}// [migrated] dropped supabase.from("${tableName}").insert — backend now handles persistence\n${indent}// ${insertStmt.replace(/\n/g, "\n" + indent + "// ")}\n`;
    const commentedThrow = throwLine ? `${indent}// ${throwLine.trim()}\n` : "";
    return commentedInsert + commentedThrow;
  });

  // 3. Replace `await supabase.functions.invoke(...)` — preserve the await.
  //    Pattern handles multi-line argument blocks.
  const invokeRe = /(await\s+)?supabase\.functions\.invoke\(\s*["']([\w-]+)["']\s*,\s*\{\s*body:\s*\{([\s\S]*?)\}\s*,?\s*\}\s*\)/g;
  out = out.replace(invokeRe, (match, awaitKw, templateName, bodyInner) => {
    const endpoint = TEMPLATE_TO_ENDPOINT[templateName];
    if (!endpoint) {
      report.manualReview.push(`${path}: unknown invoke template "${templateName}" — leaving call in place`);
      return match;
    }

    // Find templateData: { ... } block — that's the data Lovable's edge function
    // would have received. Fall back to detecting a *Form variable name if no
    // templateData is present.
    const tdMatch = bodyInner.match(/templateData:\s*(\{[\s\S]*?\})\s*,?\s*$/m)
      || bodyInner.match(/templateData:\s*(\{[\s\S]*?\})\s*,/);
    const payloadExpr = tdMatch ? tdMatch[1].trim() : extractFormStateVar(bodyInner) || "{}";

    changed = true;
    const prefix = awaitKw ? "await " : "";
    return `${prefix}(async () => {
        const __res = await fetch("${endpoint}", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(${payloadExpr}),
        });
        if (!__res.ok) {
          const __data = await __res.json().catch(() => ({}));
          throw new Error(__data.error || "Request failed (" + __res.status + ")");
        }
        return __res;
      })()`;
  });

  // 4. Flag any remaining supabase.from() that we didn't drop above (e.g. selects).
  const fromRe = /supabase\.from\(\s*["']([^"']+)["']\s*\)/g;
  for (const m of out.matchAll(fromRe)) {
    // Skip if it's already inside a commented-out line.
    const before = out.slice(Math.max(0, m.index - 80), m.index);
    if (/\/\/\s*$/.test(before) || /\/\/[^\n]*$/.test(before)) continue;
    report.manualReview.push(`${path}: supabase.from("${m[1]}") still present (likely a SELECT) — review manually`);
  }

  return { out, changed };
}

// Try to infer the form-state variable being insert()'d when no templateData
// is present (typical when only DB write exists). Returns expression or null.
function extractFormStateVar(snippet) {
  const m = snippet.match(/(\w+Form|\w+State)\b/);
  return m ? m[1] : null;
}

const files = await walk(SRC);
for (const path of files) {
  const source = await readFile(path, "utf8");
  if (!source.includes("supabase")) continue;
  const { out, changed } = transform(source, relative(ROOT, path));
  if (changed && out !== source) {
    await writeFile(path, out);
    report.changedFiles.push(relative(ROOT, path));
  }
}

console.log("\n=== lovable-to-cf codemod report ===");
console.log(`Files changed (${report.changedFiles.length}):`);
for (const f of report.changedFiles) console.log("  " + f);

if (report.removedInserts.length > 0) {
  console.log(`\nDB inserts commented out (${report.removedInserts.length}):`);
  for (const note of report.removedInserts) console.log("  - " + note);
}

if (report.manualReview.length > 0) {
  console.log(`\nManual review needed (${report.manualReview.length}):`);
  for (const note of report.manualReview) console.log("  • " + note);
} else {
  console.log("\nNo manual-review items.");
}
