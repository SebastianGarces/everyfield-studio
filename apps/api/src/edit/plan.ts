import { EDIT_RULES } from "@studio/shared";
import type { AudioAnalysis } from "./analysis.ts";
import { sentencesFromWords } from "./boundaries.ts";
import type { TranscriptSegment } from "./transcriber.ts";

/**
 * Which parts of [start, end] of the raw recording to keep. Every pause of at least `minPauseSeconds` is cut
 * down to `2 × paddingSeconds` (the PoC `cut_pauses.py` rule: 0.35 s either side, a natural beat), except a
 * pause the preacher asked for (see `readPauses`) or one a decision keeps or shortens (`pause-review.ts`). Keep
 * segments are relative to `start`, ready for `-ss start` input seeking.
 */
export interface EditPlan {
  startSeconds: number;
  endSeconds: number;
  keeps: { startSeconds: number; endSeconds: number }[];
  pausesShortened: number;
  removedSeconds: number;
  /** Pauses left whole (a decision, or the preacher asked the room to pray or reflect), in seconds of the raw recording. */
  pausesKept: Pause[];
  /**
   * The benediction kept after the sermon (`appendClosing`), in seconds of the raw recording. Then `endSeconds` is
   * the benediction's end, and the sermon's own end is where the keep before it stops.
   */
  closing?: { startSeconds: number; endSeconds: number };
}

type Silence = AudioAnalysis["silences"][number];

export interface Pause extends Silence {
  /** Set when the pause is kept whole: the sentence just before it, which invites the room to pray or reflect. */
  heldFor?: string;
  /** Short sounds with no words inside the pause (a sip of water, a cough, a page), joined into it by `readPauses`. */
  noises?: Silence[];
  /** What to do with the pause, when something decided it (`pause-review.ts`); without one the rules above decide. */
  decision?: PauseDecision;
}

/**
 * keep: leave the pause whole. shorten: leave `keepSeconds` of it. cut: down to the natural beat, as the rules do.
 * Only the length is decided here: where the cut goes is always the planner's, inside the silence.
 */
export interface PauseDecision {
  action: "keep" | "shorten" | "cut";
  keepSeconds?: number;
  reason: string;
  by: "ai" | "rules";
}

interface EditRules {
  minPauseSeconds: number;
  pausePaddingSeconds: number;
  minKeepSeconds: number;
  maxNoiseSeconds: number;
}

/**
 * A sentence that gives the room time to pray or reflect: the silence after it is part of the service. Only an
 * invitation counts ("take a moment and pray", "let's pray", "bow your heads"): a sermon says "praying" and
 * "reflect" in passing, and the pause after that is an ordinary one.
 */
const PRAYER_CUE = new RegExp(
  [
    String.raw`\b(let'?s|let us|go ahead and|take (a|some) (moment|minute|second|time)s? (and|to)|opportunity to|invite you to|i want (you|us) to|i'd like (you|us) to|would you|join me( and| to| in)?)( \w+){0,3} (pray|reflect|confess|bow)\b`,
    String.raw`\b(bow|bowing) (your|our) heads?\b`,
    String.raw`\bclose (your|our) eyes\b`,
    String.raw`\b(moment|minute) of silence\b`,
  ].join("|"),
  "i",
);

/**
 * The pauses to plan with, read against a word-level transcript of the sermon (null when no transcriber runs).
 *
 * - A short sound between two pauses with no word in it is noise, not speech: the two are one pause. Otherwise a
 *   sip of water inside a long silence was kept as a 1 s fragment between two cuts, and the preacher jumped
 *   position three times without saying anything (seen on a real sermon).
 * - A pause right after a sentence inviting the room to pray or reflect ("Go ahead and take a moment and pray.")
 *   is held: it is part of the service, not dead air.
 */
export function readPauses(silences: Silence[], words: TranscriptSegment[] | null, rules: EditRules = EDIT_RULES): { pauses: Pause[]; noisesJoined: number } {
  const sorted = [...silences].sort((a, b) => a.startSeconds - b.startSeconds);
  if (!words) return { pauses: sorted, noisesJoined: 0 };
  const sentences = sentencesFromWords(words);
  const spoken = sentences.flatMap((s) => s.wordTimes);
  const speechIn = (a: number, b: number) => spoken.some((w) => w.startSeconds < b && w.endSeconds > a);

  const pauses: Pause[] = [];
  let noisesJoined = 0;
  for (const s of sorted) {
    const prev = pauses.at(-1);
    if (prev && s.startSeconds - prev.endSeconds <= rules.maxNoiseSeconds && !speechIn(prev.endSeconds, s.startSeconds)) {
      prev.noises = [...(prev.noises ?? []), { startSeconds: prev.endSeconds, endSeconds: s.startSeconds }];
      prev.endSeconds = Math.max(prev.endSeconds, s.endSeconds);
      noisesJoined++;
    } else pauses.push({ ...s });
  }

  for (const p of pauses) {
    if (p.endSeconds - p.startSeconds < rules.minPauseSeconds) continue;
    const before = sentences.findLast((s) => s.startSeconds < p.startSeconds);
    if (before && p.startSeconds - before.endSeconds <= 1.5 && PRAYER_CUE.test(before.text)) p.heldFor = before.text;
  }
  return { pauses, noisesJoined };
}

export function planEdit(silences: Pause[], startSeconds: number, endSeconds: number, rules: EditRules = EDIT_RULES): EditPlan {
  if (!(endSeconds > startSeconds)) throw new Error(`planEdit: end ${endSeconds} is not after start ${startSeconds}`);
  const pad = rules.pausePaddingSeconds;
  const span = endSeconds - startSeconds;
  const cuts: { from: number; to: number }[] = [];
  const pausesKept: Pause[] = [];
  for (const s of silences) {
    const a = Math.max(s.startSeconds, startSeconds) - startSeconds;
    const b = Math.min(s.endSeconds, endSeconds) - startSeconds;
    if (b - a < rules.minPauseSeconds) continue;
    const action = s.decision?.action ?? (s.heldFor ? "keep" : "cut");
    if (action === "keep") {
      pausesKept.push(s);
      continue;
    }
    // The cut leaves `pad` before the next word, as the rules always do; a shortened pause keeps the rest of its beat
    // after the line it lets land. A pause touching the very start or end is trimmed on its inner side only.
    const left = action === "shorten" ? Math.min(b - a, Math.max(2 * pad, s.decision!.keepSeconds ?? 0)) : 2 * pad;
    let from = a <= 0 ? 0 : a + left - pad;
    let to = b >= span ? span : b - pad;
    // A seam never lands on a sound inside the pause (half a sip of water): the cut takes the whole sound instead.
    for (const n of s.noises ?? []) {
      const na = n.startSeconds - startSeconds;
      const nb = n.endSeconds - startSeconds;
      if (from > na && from < nb) from = na;
      if (to > na && to < nb) to = nb;
    }
    if (to - from > 0.05) cuts.push({ from, to });
  }

  // Never leave a sliver of speech between two cuts (or between a cut and either end): drop the cut that removes
  // less next to the shortest sliver until none is left. The pause it would have shortened stays as it was.
  for (;;) {
    let worst = -1;
    let worstLength = rules.minKeepSeconds;
    for (let k = 0; k <= cuts.length; k++) {
      const from = k === 0 ? 0 : cuts[k - 1]!.to;
      const to = k === cuts.length ? span : cuts[k]!.from;
      if (to - from > 0.05 && to - from < worstLength && cuts.length > 0) {
        worst = k;
        worstLength = to - from;
      }
    }
    if (worst < 0) break;
    const neighbours = [worst - 1, worst].filter((c) => c >= 0 && c < cuts.length);
    const drop = neighbours.reduce((x, y) => (cuts[y]!.to - cuts[y]!.from < cuts[x]!.to - cuts[x]!.from ? y : x));
    cuts.splice(drop, 1);
  }

  const keeps: EditPlan["keeps"] = [];
  let cursor = 0;
  let removed = 0;
  for (const c of cuts) {
    if (c.from > cursor) keeps.push({ startSeconds: r3(cursor), endSeconds: r3(c.from) });
    removed += c.to - c.from;
    cursor = c.to;
  }
  if (span - cursor > 0.05) keeps.push({ startSeconds: r3(cursor), endSeconds: r3(span) });
  return { startSeconds, endSeconds, keeps, pausesShortened: cuts.length, removedSeconds: r3(removed), pausesKept };
}

/**
 * The sermon's plan with the benediction's appended as its last segment (see `benediction.ts`). Both are planned by
 * `planEdit` on their own, so the benediction's pauses are shortened by the same rules; what lies between the two
 * (communion, a song) is not kept. The result still reads [start, end] of the raw recording with keeps relative to
 * `start`, so loudness and render take it unchanged.
 */
export function appendClosing(sermon: EditPlan, closing: EditPlan): EditPlan {
  if (!(closing.startSeconds >= sermon.endSeconds)) throw new Error(`appendClosing: closing at ${closing.startSeconds} starts before the sermon ends at ${sermon.endSeconds}`);
  const offset = closing.startSeconds - sermon.startSeconds;
  return {
    startSeconds: sermon.startSeconds,
    endSeconds: closing.endSeconds,
    keeps: [...sermon.keeps, ...closing.keeps.map((k) => ({ startSeconds: r3(k.startSeconds + offset), endSeconds: r3(k.endSeconds + offset) }))],
    pausesShortened: sermon.pausesShortened + closing.pausesShortened,
    removedSeconds: r3(sermon.removedSeconds + closing.removedSeconds),
    pausesKept: [...sermon.pausesKept, ...closing.pausesKept],
    closing: { startSeconds: closing.startSeconds, endSeconds: closing.endSeconds },
  };
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;
