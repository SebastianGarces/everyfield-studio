import type { Word } from "@studio/shared";
import { FRAME_SECONDS } from "../edit/analysis.ts";

/**
 * whisper.cpp's word timings (`-ml 1 -sow`) touch: each word "ends" where the next one starts, so a pause is
 * hidden inside the word before it, and a start lands up to ~0.1 s after the speech onset (measured on Nov 29:
 * "So" spoke at 1235.50, whisper said 1235.60). Clip padding needs the real pauses, so each word boundary is
 * moved onto the quiet stretch the audio shows there: the word before ends where the quiet starts, the next one
 * starts where speech comes back. In fluent speech (no quiet stretch) the two words meet at the quietest frame
 * within 80 ms of whisper's boundary. When whisper's start was late, the word before can end up short; that only
 * makes its gap larger, and a pad stays inside the quiet stretch either way.
 */

/** A quiet stretch at least this long between two words is a pause. Shorter dips are stop consonants. */
export const MIN_PAUSE_SECONDS = 0.08;
/** How far before whisper's start of the next word the pause may be found, and how far after. */
const SEARCH_BEFORE_SECONDS = 0.8;
const SEARCH_AFTER_SECONDS = 0.1;
/** In fluent speech, how far either side of whisper's boundary the quietest frame may be. */
const DIP_SEARCH_SECONDS = 0.08;
/** Local context for the quiet threshold, either side of the boundary. */
const CONTEXT_SECONDS = 1.5;

/** Bumped when the alignment changes, so cached words are aligned again. */
export const WORD_ALIGNMENT = "audio-pauses-v1";

const percentile = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.floor(p * (s.length - 1))))] ?? -80;
};

/**
 * The quiet stretch nearest whisper's boundary `b` (in seconds), between `lo` and `hi`, or null. "Quiet" is a
 * third of the way from the local noise floor to the local speech level, so a hum or a hot mic doesn't matter.
 */
export function pauseNear(db: Float32Array, b: number, lo: number, hi: number): { startSeconds: number; endSeconds: number } | null {
  const f = (t: number) => Math.max(0, Math.min(db.length, Math.round(t / FRAME_SECONDS)));
  const context = Array.from(db.subarray(f(b - CONTEXT_SECONDS), f(b + CONTEXT_SECONDS)));
  if (context.length < 10) return null;
  const floor = percentile(context, 0.1);
  const speech = percentile(context, 0.9);
  if (speech - floor < 12) return null; // no clear speech/quiet contrast: trust whisper
  const quiet = floor + (speech - floor) / 3;
  const minFrames = Math.round(MIN_PAUSE_SECONDS / FRAME_SECONDS);
  let best: { startSeconds: number; endSeconds: number } | null = null;
  let bestD = Infinity;
  const a = f(lo);
  const z = f(hi);
  for (let i = a; i < z; ) {
    if (db[i]! >= quiet) {
      i++;
      continue;
    }
    let j = i;
    while (j < z && db[j]! < quiet) j++;
    // A pause ends where speech comes back: a quiet run cut off by the window's end is not one (it may be the
    // inside of a long silence after the word, not the gap before it).
    if (j < z && j - i >= minFrames) {
      const run = { startSeconds: i * FRAME_SECONDS, endSeconds: j * FRAME_SECONDS };
      const d = Math.abs(run.endSeconds - b);
      if (d < bestD) [best, bestD] = [run, d];
    }
    i = j;
  }
  return best;
}

/** The time of the quietest 10 ms frame in [lo, hi), or null if the range is empty. */
function quietestFrame(db: Float32Array, lo: number, hi: number): number | null {
  const a = Math.max(0, Math.round(lo / FRAME_SECONDS));
  const z = Math.min(db.length, Math.round(hi / FRAME_SECONDS));
  let best = -1;
  for (let i = a; i < z; i++) if (best < 0 || db[i]! < db[best]!) best = i;
  return best < 0 ? null : best * FRAME_SECONDS;
}

/** Words with each boundary moved onto the pause the audio shows there (see above). `db`: 10 ms frame levels. */
export function alignWordsToAudio(words: Word[], db: Float32Array): Word[] {
  const out = words.map((w) => ({ ...w }));
  for (let k = 1; k < out.length; k++) {
    const prev = out[k - 1]!;
    const next = out[k]!;
    const b = next.startSeconds;
    const lo = Math.max(prev.startSeconds + 0.05, b - SEARCH_BEFORE_SECONDS);
    const hi = Math.min(next.endSeconds - 0.02, b + SEARCH_AFTER_SECONDS);
    if (hi <= lo) continue;
    const pause = pauseNear(db, b, lo, hi);
    if (!pause) {
      // Fluent speech: no pause, but the words still meet at the quietest frame near whisper's boundary.
      if (next.startSeconds - prev.endSeconds > 0.001) continue;
      const dip = quietestFrame(db, Math.max(lo, b - DIP_SEARCH_SECONDS), Math.min(hi, b + DIP_SEARCH_SECONDS));
      if (dip != null) prev.endSeconds = next.startSeconds = round(dip);
      continue;
    }
    if (pause.endSeconds - pause.startSeconds <= next.startSeconds - prev.endSeconds) continue;
    prev.endSeconds = round(Math.max(prev.startSeconds + 0.02, Math.min(prev.endSeconds, pause.startSeconds)));
    next.startSeconds = round(Math.min(next.endSeconds - 0.02, pause.endSeconds));
  }
  return out;
}

const round = (n: number) => Math.round(n * 1000) / 1000;
