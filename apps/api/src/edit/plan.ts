import { EDIT_RULES } from "@studio/shared";
import type { AudioAnalysis } from "./analysis.ts";

/**
 * Which parts of [start, end] of the raw recording to keep. Every pause of at least `minPauseSeconds` is cut
 * down to `2 × paddingSeconds` (the PoC `cut_pauses.py` rule: 0.35 s either side, a natural beat).
 * Keep segments are relative to `start`, ready for `-ss start` input seeking.
 */
export interface EditPlan {
  startSeconds: number;
  endSeconds: number;
  keeps: { startSeconds: number; endSeconds: number }[];
  pausesShortened: number;
  removedSeconds: number;
}

export function planEdit(
  silences: AudioAnalysis["silences"],
  startSeconds: number,
  endSeconds: number,
  rules: { minPauseSeconds: number; pausePaddingSeconds: number } = EDIT_RULES,
): EditPlan {
  if (!(endSeconds > startSeconds)) throw new Error(`planEdit: end ${endSeconds} is not after start ${startSeconds}`);
  const pad = rules.pausePaddingSeconds;
  const keeps: EditPlan["keeps"] = [];
  let cursor = 0;
  let pausesShortened = 0;
  let removed = 0;
  const span = endSeconds - startSeconds;
  for (const s of silences) {
    const a = Math.max(s.startSeconds, startSeconds) - startSeconds;
    const b = Math.min(s.endSeconds, endSeconds) - startSeconds;
    if (b - a < rules.minPauseSeconds) continue;
    // A pause touching the very start or end is trimmed to the padding on its inner side only.
    const cutFrom = a <= 0 ? 0 : a + pad;
    const cutTo = b >= span ? span : b - pad;
    if (cutTo - cutFrom <= 0.05) continue;
    if (cutFrom > cursor) keeps.push({ startSeconds: r3(cursor), endSeconds: r3(cutFrom) });
    removed += cutTo - cutFrom;
    pausesShortened++;
    cursor = cutTo;
  }
  if (span - cursor > 0.05) keeps.push({ startSeconds: r3(cursor), endSeconds: r3(span) });
  return { startSeconds, endSeconds, keeps, pausesShortened, removedSeconds: r3(removed) };
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;
