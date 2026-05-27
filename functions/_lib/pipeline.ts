// Submission pipeline.
//
// Splits destinations into two tiers:
//   - CRITICAL: failure returns 502 to the user. Owner notification (MailChannels)
//     is critical because it's how the owner finds out a submission happened.
//   - BEST-EFFORT: runs via waitUntil(). Failure is logged but never breaks the
//     form. Sheets append and GHL sync go here — the email already went out, so
//     a Sheets blip doesn't lose data.

import type { Env } from "./env";
import { sheetsEnabled, ghlEnabled } from "./env";
import { sendEmail, type SendEmailInput } from "./destinations/mailchannels";
import { appendRow } from "./destinations/sheets";
import { upsertAndTag, type GhlContactInput } from "./destinations/ghl";

export interface PipelineInput {
  // Critical: owner notification email (always sent)
  notification: SendEmailInput;

  // Best-effort: Sheet append (only fires if sheetsEnabled and sheetId provided)
  sheet?: {
    sheetId: string | undefined;
    tab: string;
    row: (string | number)[];
  };

  // Best-effort: GHL upsert + tag (only fires if ghlEnabled)
  ghl?: {
    contact: GhlContactInput;
    extraTags?: string[];
  };
}

export interface PipelineContext {
  waitUntil: (promise: Promise<unknown>) => void;
}

export interface PipelineResult {
  ok: boolean;
  error?: string;
}

export async function dispatch(
  env: Env,
  ctx: PipelineContext,
  input: PipelineInput,
): Promise<PipelineResult> {
  // 1. CRITICAL: notify the owner. If this throws, we 502.
  try {
    await sendEmail(env, input.notification);
  } catch (err) {
    console.error("pipeline: notification failed", err);
    return { ok: false, error: "Could not send. Please try again." };
  }

  // 2. BEST-EFFORT: Sheets append. Skipped if not configured.
  if (input.sheet && input.sheet.sheetId && sheetsEnabled(env)) {
    const { sheetId, tab, row } = input.sheet;
    ctx.waitUntil(
      appendRow(env, sheetId, tab, row).catch((err) => {
        console.error(`pipeline: sheets append failed (tab=${tab})`, err);
      }),
    );
  }

  // 3. BEST-EFFORT: GHL upsert + tag. Skipped if not configured.
  if (input.ghl && ghlEnabled(env)) {
    const { contact, extraTags } = input.ghl;
    ctx.waitUntil(
      upsertAndTag(env, contact, extraTags).catch((err) => {
        console.error("pipeline: ghl upsert failed", err);
      }),
    );
  }

  return { ok: true };
}
