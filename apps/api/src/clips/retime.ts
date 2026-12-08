import { padAfter, padBefore, START_SLACK_SECONDS, type Word } from "@studio/shared";
import { join } from "node:path";
import { readWavLevels } from "../edit/analysis.ts";
import type { Transcriber } from "../edit/transcriber.ts";
import { extractAudioArgs, run } from "../media/ffmpeg.ts";
import { alignWordsToAudio } from "./align.ts";

/**
 * Why clips re-time their words. The sermon is transcribed once, end to end, and whisper's word times drift
 * inside a long run: measured on the Dec 6 clips against a separate timing (whisper DTW), mid-phrase words sat a
 * median 330–720 ms off, a different way per clip (some early, some late). Only words right after a clear pause
 * were right, because `alignWordsToAudio` moves those onto the pause. The same model run on just the clip's few
 * minutes of audio agrees with DTW to a median 120–240 ms. So each clip's stretch is heard again on its own, and
 * its timings replace the long run's. The words themselves (and any caption corrections) stay as they were.
 */

/** Heard around each clip, so a Trim that widens the clip a little still finds re-timed words. */
export const RETIME_MARGIN_SECONDS = 10;

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9']/g, "");

/** Index pairs [inWords, inHeard] of the longest run of matching words, in order. */
function matchWords(a: Word[], b: Word[]): [number, number][] {
  const A = a.map((w) => norm(w.text));
  const B = b.map((w) => norm(w.text));
  const dp = Array.from({ length: A.length + 1 }, () => new Int32Array(B.length + 1));
  for (let i = A.length - 1; i >= 0; i--)
    for (let j = B.length - 1; j >= 0; j--) dp[i]![j] = A[i] && A[i] === B[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const out: [number, number][] = [];
  for (let i = 0, j = 0; i < A.length && j < B.length; ) {
    if (A[i] && A[i] === B[j]) out.push([i++, j++]);
    else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) i++;
    else j++;
  }
  return out;
}

/**
 * `words` with the timings of `heard` (the same speech, heard again) between the first and last word they share.
 * A word `heard` missed is placed between its matched neighbours where the old timing put it, proportionally.
 * Words outside that stretch keep their times.
 */
export function transferTimings(words: Word[], heard: Word[], range: { startSeconds: number; endSeconds: number }): Word[] {
  const lo = words.findIndex((w) => w.startSeconds >= range.startSeconds);
  if (lo < 0) return words;
  let hi = words.findIndex((w) => w.startSeconds >= range.endSeconds);
  if (hi < 0) hi = words.length;
  const span = words.slice(lo, hi);
  const pairs = matchWords(span, heard);
  if (pairs.length < 2) return words;
  const out = words.map((w) => ({ ...w }));
  // Old time → new time, linear between matched word starts.
  const anchors = pairs.map(([i, j]) => [span[i]!.startSeconds, heard[j]!.startSeconds] as const);
  const remap = (t: number) => {
    let k = 0;
    while (k < anchors.length - 2 && anchors[k + 1]![0] <= t) k++;
    const [a0, b0] = anchors[k]!;
    const [a1, b1] = anchors[k + 1]!;
    return a1 === a0 ? b0 : b0 + ((t - a0) * (b1 - b0)) / (a1 - a0);
  };
  const first = pairs[0]![0];
  const last = pairs.at(-1)![0];
  const matched = new Map(pairs);
  for (let i = first; i <= last; i++) {
    const w = out[lo + i]!;
    const j = matched.get(i);
    const start = j != null ? heard[j]!.startSeconds : remap(w.startSeconds);
    const end = j != null ? heard[j]!.endSeconds : remap(w.endSeconds);
    w.startSeconds = round(start);
    w.endSeconds = round(Math.max(start + 0.02, end));
  }
  // Keep the words in order where the re-timed stretch meets the old one.
  for (let i = Math.max(1, lo + first); i <= lo + last + 1 && i < out.length; i++) {
    const prev = out[i - 1]!;
    if (out[i]!.startSeconds < prev.startSeconds) out[i]!.startSeconds = prev.startSeconds;
    if (prev.endSeconds > out[i]!.startSeconds) prev.endSeconds = out[i]!.startSeconds;
  }
  return out;
}

/** A clip's cut points. */
export interface ClipWindow {
  startSeconds: number;
  endSeconds: number;
}

/**
 * The cut points of a clip whose words were re-timed: padded around its first and last word's new times, the way
 * the picker pads them (`windowBounds`). Re-timing moves words by up to a second; a window kept from the old times
 * could cut off its first or last word, or take in a neighbour's. `first`/`last`: indices into `words`.
 */
export function repadWindow(words: Word[], first: number, last: number, bounds: { lo: number; hi: number }): ClipWindow {
  const spoken = (i: number, step: -1 | 1) => {
    for (let k = i + step; k >= 0 && k < words.length; k += step) if (words[k]!.text.trim()) return words[k]!;
    return null;
  };
  return {
    startSeconds: padBefore(words[first]!.startSeconds, spoken(first, -1)?.endSeconds ?? null, Math.max(0, bounds.lo)),
    endSeconds: padAfter(words[last]!.endSeconds, spoken(last, 1)?.startSeconds ?? null, bounds.hi),
  };
}

/** Index of a clip's first and last spoken word (the ones its captions start and end on), or null. */
function clipEdges(words: Word[], c: ClipWindow): { first: number; last: number } | null {
  let first = -1;
  let last = -1;
  words.forEach((w, i) => {
    if (!w.text.trim() || w.startSeconds < c.startSeconds - START_SLACK_SECONDS || w.startSeconds >= c.endSeconds) return;
    if (first < 0) first = i;
    last = i;
  });
  return first < 0 ? null : { first, last };
}

/**
 * The words of each clip, heard again on their own from the master (see above), with each boundary moved onto
 * the audio's pauses as for the whole sermon. Returns all words with those stretches re-timed, and each clip's
 * window padded around its re-timed first and last word. A clip whose re-hearing fails keeps the sermon-long
 * times and its window (`onError` is told): better timing must never stop clips being made.
 */
export async function retimeClips(
  words: Word[],
  clips: ClipWindow[],
  opts: { master: string; transcriber: Transcriber; workDir: string; bounds: { lo: number; hi: number }; signal?: AbortSignal; onError?: (err: unknown) => void },
): Promise<{ words: Word[]; windows: ClipWindow[] }> {
  // Words keep their index through re-timing, so each clip's edges are found once, on the times it was picked on.
  const edges = clips.map((c) => clipEdges(words, c));
  let out = words;
  for (const c of clips) {
    const range = { startSeconds: Math.max(0, c.startSeconds - RETIME_MARGIN_SECONDS), endSeconds: c.endSeconds + RETIME_MARGIN_SECONDS };
    const wav = join(opts.workDir, `retime-${Math.round(range.startSeconds * 1000)}.wav`);
    try {
      await run("ffmpeg", extractAudioArgs(opts.master, wav, range), { signal: opts.signal });
      const duration = range.endSeconds - range.startSeconds;
      const heard = await opts.transcriber.transcribe(wav, { startSeconds: 0, endSeconds: duration }, opts.workDir, { granularity: "word", signal: opts.signal });
      const aligned = alignWordsToAudio(heard, (await readWavLevels(wav)).db).map((w) => ({
        ...w,
        startSeconds: w.startSeconds + range.startSeconds,
        endSeconds: w.endSeconds + range.startSeconds,
      }));
      out = transferTimings(out, aligned, range);
    } catch (err) {
      opts.signal?.throwIfAborted();
      opts.onError?.(err);
    } finally {
      await Bun.file(wav).delete().catch(() => {});
    }
  }
  // Windows from the final times (a neighbouring clip's margin may have re-timed this one's edges too). Padding
  // words whose times did not move gives the window the picker made.
  const windows = clips.map((c, n) => {
    const e = edges[n];
    return e ? repadWindow(out, e.first, e.last, opts.bounds) : { startSeconds: c.startSeconds, endSeconds: c.endSeconds };
  });
  return { words: out, windows };
}

const round = (n: number) => Math.round(n * 1000) / 1000;
