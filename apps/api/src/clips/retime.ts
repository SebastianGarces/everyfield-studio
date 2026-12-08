import { CLIP_RULES, padAfter, padBefore, START_SLACK_SECONDS, type Word } from "@studio/shared";
import { join } from "node:path";
import { readWavLevels } from "../edit/analysis.ts";
import type { Transcriber } from "../edit/transcriber.ts";
import { extractAudioArgs, run } from "../media/ffmpeg.ts";
import { alignWordsToAudio } from "./align.ts";
import type { Aligner } from "./aligner.ts";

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
  return applyTimings(words, matchWords(words.slice(lo, hi), heard).map(([i, j]) => [lo + i, heard[j]!] as const));
}

/**
 * `words` with new times for the words in `timed` ([index into words, its new times], in order), between the first
 * and last of them. A word in that stretch without new times is placed between its timed neighbours where its old
 * time put it, proportionally. Words outside the stretch keep their times.
 */
export function applyTimings(words: Word[], timed: readonly (readonly [number, Word])[]): Word[] {
  if (timed.length < 2) return words;
  const out = words.map((w) => ({ ...w }));
  // Old time → new time, linear between timed word starts.
  const anchors = timed.map(([i, t]) => [words[i]!.startSeconds, t.startSeconds] as const);
  const remap = (t: number) => {
    let k = 0;
    while (k < anchors.length - 2 && anchors[k + 1]![0] <= t) k++;
    const [a0, b0] = anchors[k]!;
    const [a1, b1] = anchors[k + 1]!;
    return a1 === a0 ? b0 : b0 + ((t - a0) * (b1 - b0)) / (a1 - a0);
  };
  const first = timed[0]![0];
  const last = timed.at(-1)![0];
  const at = new Map(timed);
  for (let i = first; i <= last; i++) {
    const w = out[i]!;
    const t = at.get(i);
    const start = t ? t.startSeconds : remap(w.startSeconds);
    const end = t ? t.endSeconds : remap(w.endSeconds);
    w.startSeconds = round(start);
    w.endSeconds = round(Math.max(start + 0.02, end));
  }
  // Keep the words in order where the re-timed stretch meets the old one.
  for (let i = Math.max(1, first); i <= last + 1 && i < out.length; i++) {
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

/** How a clip's word times were set: aligned to its audio, re-heard by whisper, or kept from the sermon-long pass. */
export type TimingMethod = "aligner" | "whisper" | "sermon-long";

/**
 * Each clip's words re-timed from its own audio (the clip ± RETIME_MARGIN_SECONDS of the master), best first:
 * 1. `aligner`: the known words force-aligned to the audio (see aligner.ts);
 * 2. `transcriber`: the stretch heard again by whisper, word boundaries moved onto the audio's pauses;
 * 3. neither worked: the sermon-long times stay.
 * A failure at one level is told to `onError` and the next is tried: better timing must never stop clips being
 * made. Returns all words, each clip's window padded around its re-timed first and last word (kept as picked if
 * that would take the clip outside CLIP_RULES' length), and how each clip was timed.
 */
export async function retimeClips(
  words: Word[],
  clips: ClipWindow[],
  opts: {
    master: string;
    /** How long the master is: the aligner keeps an edge only where the clip's audio was cut out of a longer one. */
    masterSeconds: number;
    aligner?: Aligner | null;
    transcriber?: Transcriber | null;
    workDir: string;
    bounds: { lo: number; hi: number };
    signal?: AbortSignal;
    onError?: (err: unknown, method: Exclude<TimingMethod, "sermon-long">) => void;
  },
): Promise<{ words: Word[]; windows: ClipWindow[]; methods: TimingMethod[] }> {
  // Words keep their index through re-timing, so each clip's edges are found once, on the times it was picked on.
  const edges = clips.map((c) => clipEdges(words, c));
  const methods: TimingMethod[] = [];
  let out = words;
  for (const c of clips) {
    const range = { startSeconds: Math.max(0, c.startSeconds - RETIME_MARGIN_SECONDS), endSeconds: Math.min(opts.masterSeconds, c.endSeconds + RETIME_MARGIN_SECONDS) };
    const wav = join(opts.workDir, `retime-${Math.round(range.startSeconds * 1000)}.wav`);
    const shift = (w: Word) => ({ ...w, startSeconds: w.startSeconds + range.startSeconds, endSeconds: w.endSeconds + range.startSeconds });
    let method: TimingMethod = "sermon-long";
    try {
      await run("ffmpeg", extractAudioArgs(opts.master, wav, range), { signal: opts.signal });
      if (opts.aligner) {
        try {
          out = applyTimings(out, await alignedWords(opts.aligner, wav, out, range, opts.masterSeconds, opts.signal));
          method = "aligner";
        } catch (err) {
          opts.signal?.throwIfAborted();
          opts.onError?.(err, "aligner");
        }
      }
      if (method === "sermon-long" && opts.transcriber) {
        try {
          const duration = range.endSeconds - range.startSeconds;
          const heard = await opts.transcriber.transcribe(wav, { startSeconds: 0, endSeconds: duration }, opts.workDir, { granularity: "word", signal: opts.signal });
          out = transferTimings(out, alignWordsToAudio(heard, (await readWavLevels(wav)).db).map(shift), range);
          method = "whisper";
        } catch (err) {
          opts.signal?.throwIfAborted();
          opts.onError?.(err, "whisper");
        }
      }
    } catch (err) {
      // The clip's audio could not be cut out at all: keep the sermon-long times.
      opts.signal?.throwIfAborted();
      opts.onError?.(err, opts.aligner ? "aligner" : "whisper");
    } finally {
      await Bun.file(wav).delete().catch(() => {});
    }
    methods.push(method);
  }
  // Windows from the final times (a neighbouring clip's margin may have re-timed this one's edges too). Padding
  // words whose times did not move gives the window the picker made. A clip that re-padding would push outside the
  // length rules (30 s to 3:00) keeps the window it was picked with.
  const windows = clips.map((c, n) => {
    const e = edges[n];
    const kept = { startSeconds: c.startSeconds, endSeconds: c.endSeconds };
    if (!e) return kept;
    const w = repadWindow(out, e.first, e.last, opts.bounds);
    const fits = (x: ClipWindow) => x.endSeconds - x.startSeconds >= CLIP_RULES.minSeconds && x.endSeconds - x.startSeconds <= CLIP_RULES.maxSeconds;
    return fits(kept) && !fits(w) ? kept : w;
  });
  return { words: out, windows, methods };
}

/** At least this share of the words must be placed, or the alignment is not trusted (garbled or wrong audio). */
const MIN_ALIGNED_SHARE = 0.8;

/**
 * Words are aligned only this far inside the audio they are given. Their old times can be a second off, so a word
 * listed near the audio's edge may be spoken past it; forced alignment must place every word it is given and
 * would crush those into the last frames (seen when measuring: 15 words squeezed into 2 s). The audio beyond
 * the outermost listed words is matched to silence instead, which the aligner allows.
 */
export const ALIGN_EDGE_SECONDS = 2;

/**
 * The words inside `range` that the aligner placed in the range's WAV: [index into `words`, its times in seconds of
 * the master]. The aligner answers word for word, in the order it was asked, so each time goes back to the very word
 * it was found for; matching by text could hand it to another saying of the same word ("the", "we").
 */
async function alignedWords(aligner: Aligner, wav: string, words: Word[], range: ClipWindow, masterSeconds: number, signal?: AbortSignal): Promise<(readonly [number, Word])[]> {
  // Where the audio was cut out of a longer recording, the words stay ALIGN_EDGE_SECONDS inside the cut. At the
  // recording's own start or end there is no speech beyond it, so words listed up to ALIGN_EDGE_SECONDS past it
  // (their old times may be that far off) are spoken inside the audio and are aligned too.
  const lo = range.startSeconds > 0 ? range.startSeconds + ALIGN_EDGE_SECONDS : range.startSeconds - ALIGN_EDGE_SECONDS;
  const hi = range.endSeconds < masterSeconds - 0.05 ? range.endSeconds - ALIGN_EDGE_SECONDS : range.endSeconds + ALIGN_EDGE_SECONDS;
  const inside = words.flatMap((w, i) => (w.text.trim() && w.startSeconds >= lo && w.endSeconds <= hi ? [i] : []));
  if (inside.length === 0) throw new Error("no words to align in this clip");
  const times = await aligner.align(wav, inside.map((i) => words[i]!.text.trim()), { signal });
  const placed = inside.flatMap((i, k) => {
    const t = times[k];
    return t ? [[i, { text: words[i]!.text, startSeconds: t.startSeconds + range.startSeconds, endSeconds: t.endSeconds + range.startSeconds }] as const] : [];
  });
  if (placed.length < MIN_ALIGNED_SHARE * inside.length) throw new Error(`the aligner placed only ${placed.length} of ${inside.length} words`);
  return placed;
}

const round = (n: number) => Math.round(n * 1000) / 1000;
