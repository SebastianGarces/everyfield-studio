import type { Word } from "@studio/shared";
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
  for (let i = lo + first + 1; i <= lo + last + 1 && i < out.length; i++) {
    const prev = out[i - 1]!;
    if (out[i]!.startSeconds < prev.startSeconds) out[i]!.startSeconds = prev.startSeconds;
    if (prev.endSeconds > out[i]!.startSeconds) prev.endSeconds = out[i]!.startSeconds;
  }
  return out;
}

/**
 * The words of each clip, heard again on their own from the master (see above), with each boundary moved onto
 * the audio's pauses as for the whole sermon. Returns all words with those stretches re-timed.
 */
export async function retimeClips(
  words: Word[],
  clipRanges: { startSeconds: number; endSeconds: number }[],
  opts: { master: string; transcriber: Transcriber; workDir: string; signal?: AbortSignal },
): Promise<Word[]> {
  let out = words;
  for (const c of clipRanges) {
    const range = { startSeconds: Math.max(0, c.startSeconds - RETIME_MARGIN_SECONDS), endSeconds: c.endSeconds + RETIME_MARGIN_SECONDS };
    const wav = join(opts.workDir, `retime-${Math.round(range.startSeconds * 1000)}.wav`);
    await run("ffmpeg", extractAudioArgs(opts.master, wav, range), { signal: opts.signal });
    try {
      const duration = range.endSeconds - range.startSeconds;
      const heard = await opts.transcriber.transcribe(wav, { startSeconds: 0, endSeconds: duration }, opts.workDir, { granularity: "word", signal: opts.signal });
      const aligned = alignWordsToAudio(heard, (await readWavLevels(wav)).db).map((w) => ({
        ...w,
        startSeconds: w.startSeconds + range.startSeconds,
        endSeconds: w.endSeconds + range.startSeconds,
      }));
      out = transferTimings(out, aligned, range);
    } finally {
      await Bun.file(wav).delete().catch(() => {});
    }
  }
  return out;
}

const round = (n: number) => Math.round(n * 1000) / 1000;
