import type { CaptionLine } from "./api.ts";
import { CLIP_RULES, formatClipLength, REEL_ASPECT } from "./domain.ts";

/**
 * Pure clip-window math shared by the API and the clip trim editor, so what the editor previews (range, caption
 * lines, sentence edges, 9:16 crop) is exactly what the render produces.
 */

/** One transcribed word, in seconds of the edited master. */
export interface Word {
  startSeconds: number;
  endSeconds: number;
  text: string;
  /** What speech-to-text wrote, when a caption correction changed `text` ("naval" for "navel"). */
  heard?: string;
}

export interface Sentence {
  words: Word[];
  startSeconds: number;
  endSeconds: number;
  text: string;
}

export const ENDS_SENTENCE = /[.!?]["'”’)\]]*$/;
/** A pause this long ends a sentence even if the transcriber left out the full stop. */
export const SENTENCE_GAP_SECONDS = 0.9;

/**
 * A "sentence" longer than this was split by neither punctuation nor a long pause (whisper sometimes drops
 * punctuation for a stretch). It is cut at its largest internal pause, again until every piece fits, so a
 * fast talker still gives places to cut. A piece cut this way is not a finished sentence (see `endsThought`).
 */
export const MAX_SENTENCE_SECONDS = 20;

export function toSentences(words: Word[], maxSentenceSeconds = MAX_SENTENCE_SECONDS): Sentence[] {
  return punctuatedSentences(words).flatMap((s) => splitLong(s, maxSentenceSeconds));
}

function sentenceOf(words: Word[]): Sentence {
  return { words, startSeconds: words[0]!.startSeconds, endSeconds: words.at(-1)!.endSeconds, text: words.map((w) => w.text.trim()).join(" ") };
}

function splitLong(s: Sentence, max: number): Sentence[] {
  if (s.endSeconds - s.startSeconds <= max || s.words.length < 2) return [s];
  let at = 1;
  let widest = -Infinity;
  for (let i = 1; i < s.words.length; i++) {
    const gap = s.words[i]!.startSeconds - s.words[i - 1]!.endSeconds;
    if (gap > widest) [widest, at] = [gap, i];
  }
  return [...splitLong(sentenceOf(s.words.slice(0, at)), max), ...splitLong(sentenceOf(s.words.slice(at)), max)];
}

function punctuatedSentences(words: Word[]): Sentence[] {
  const out: Sentence[] = [];
  let cur: Word[] = [];
  const flush = () => {
    if (!cur.length) return;
    out.push(sentenceOf(cur));
    cur = [];
  };
  words.forEach((w, i) => {
    cur.push(w);
    const next = words[i + 1];
    if (ENDS_SENTENCE.test(w.text.trim()) || !next || next.startSeconds - w.endSeconds >= SENTENCE_GAP_SECONDS) flush();
  });
  return out;
}

// ── Captions ──

const MAX_WORDS = 4;
const MAX_CHARS = 18;
const BREAK_GAP_SECONDS = 0.45;
const MIN_ON_SCREEN = 0.6;

/** Group words into caption lines, timed from `clipStartSeconds`. Same rules as the proven PoC (`make_clips.py`). */
export function captionLines(words: Word[], clipStartSeconds: number, clipEndSeconds: number): CaptionLine[] {
  // A word must start inside the clip: the next sentence's first word can end within the tail padding.
  const inside = words.filter(
    (w) => w.startSeconds >= clipStartSeconds - START_SLACK_SECONDS && w.startSeconds < clipEndSeconds && w.endSeconds <= clipEndSeconds + 0.3 && w.text.trim(),
  );
  const groups: Word[][] = [];
  let cur: Word[] = [];
  inside.forEach((w, i) => {
    cur.push(w);
    const text = cur.map((x) => x.text.trim()).join(" ");
    const next = inside[i + 1];
    if (cur.length >= MAX_WORDS || text.length >= MAX_CHARS || /[.,?!;:]$/.test(w.text.trim()) || !next || next.startSeconds - w.endSeconds > BREAK_GAP_SECONDS) {
      groups.push(cur);
      cur = [];
    }
  });
  const duration = clipEndSeconds - clipStartSeconds;
  return groups.map((g, i) => {
    const start = Math.max(0, g[0]!.startSeconds - clipStartSeconds);
    let end = g.at(-1)!.endSeconds - clipStartSeconds;
    const nextStart = groups[i + 1] ? groups[i + 1]![0]!.startSeconds - clipStartSeconds : duration;
    end = Math.min(Math.max(end, start + MIN_ON_SCREEN), nextStart, duration);
    // One start per displayed word (a word whose text holds a space shows as two, both at its start).
    const words = g.flatMap((w) => w.text.trim().split(/\s+/).map(() => round(Math.max(start, w.startSeconds - clipStartSeconds))));
    return { startSeconds: round(start), endSeconds: round(end), text: displayText(g.map((w) => w.text.trim()).join(" ")), words };
  });
}

/**
 * A caption line as stored: stray spaces go, casing stays exactly as transcribed or typed ("Bryan" stays "Bryan").
 * Styles that read in capitals uppercase when they draw, never in storage, so the editor and its change check see
 * the real case.
 */
export function displayText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

// ── 9:16 framing ──

/** The strip captions are drawn on, and where it sits in the 1080x1920 reel: lower third, clear of the pastor's face. */
export const CAPTION_STRIP = { width: REEL_ASPECT.width, height: 360, top: 1260 } as const;

/** Crop width for a 9:16 window of a frame `height` tall (even, as x264 needs). */
export function cropWidth(width: number, height: number): number {
  return Math.min(width, Math.round((height * 9) / 16 / 2) * 2);
}

// ── Trimming ──

/**
 * Room left before a clip's first word and after its last, so the first consonant and the last breath are never
 * cut. The pad never reaches into a neighbouring word: it shrinks to the silence between the two words, less
 * `PAD_SAFETY_SECONDS` (whisper's word edges are close, not exact), down to none when the words touch.
 */
export const CLIP_PAD_SECONDS = 0.4;
export const PAD_SAFETY_SECONDS = 0.05;

/** The pad that fits in a silence of `gapSeconds` (Infinity: no neighbour). */
export function padFor(gapSeconds: number): number {
  return Math.max(0, Math.min(CLIP_PAD_SECONDS, gapSeconds - PAD_SAFETY_SECONDS));
}

/** A clip start before a word starting at `wordStart`: padded, after the previous word, never before `minSeconds`. */
export function padBefore(wordStart: number, prevWordEnd: number | null, minSeconds = 0): number {
  const pad = padFor(prevWordEnd == null ? Infinity : wordStart - prevWordEnd);
  return round(Math.min(wordStart, Math.max(minSeconds, wordStart - pad)));
}

/** A clip end after a word ending at `wordEnd`: padded, before the next word, never after `maxSeconds`. */
export function padAfter(wordEnd: number, nextWordStart: number | null, maxSeconds = Infinity): number {
  const pad = padFor(nextWordStart == null ? Infinity : nextWordStart - wordEnd);
  return round(Math.max(wordEnd, Math.min(maxSeconds, wordEnd + pad)));
}

export interface ClipWindow {
  startSeconds: number;
  endSeconds: number;
}

/** Which part of the window a drag moves. */
export type TrimEdge = "start" | "end" | "move";

/** Where a clip may sit in the master: the sermon, not the opening or closing clip around it. */
export interface TrimBounds {
  minSeconds: number;
  maxSeconds: number;
}

export function trimBounds(durationSeconds: number, openingClipSeconds: number | null, closingClipSeconds: number | null): TrimBounds {
  return { minSeconds: openingClipSeconds ?? 0, maxSeconds: durationSeconds - (closingClipSeconds ?? 0) };
}

/**
 * Move one part of a window and keep it valid: inside `bounds` and `CLIP_RULES.minSeconds`–`maxSeconds` long.
 * The edge being dragged gives way; the other edge stays put (for `move`, the length stays put).
 */
export function clampWindow(w: ClipWindow, edge: TrimEdge, bounds: TrimBounds, rules: { minSeconds: number; maxSeconds: number } = CLIP_RULES): ClipWindow {
  const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));
  if (edge === "move") {
    const length = clamp(w.endSeconds - w.startSeconds, rules.minSeconds, rules.maxSeconds);
    const start = clamp(w.startSeconds, bounds.minSeconds, bounds.maxSeconds - length);
    return { startSeconds: round(start), endSeconds: round(Math.min(start + length, bounds.maxSeconds)) };
  }
  if (edge === "start") {
    const lo = Math.max(bounds.minSeconds, w.endSeconds - rules.maxSeconds);
    const hi = w.endSeconds - rules.minSeconds;
    return { startSeconds: round(clamp(w.startSeconds, lo, hi)), endSeconds: round(w.endSeconds) };
  }
  const lo = w.startSeconds + rules.minSeconds;
  const hi = Math.min(bounds.maxSeconds, w.startSeconds + rules.maxSeconds);
  return { startSeconds: round(w.startSeconds), endSeconds: round(clamp(w.endSeconds, lo, hi)) };
}

/** A clip window the render accepts, or the reason it doesn't. */
export function checkWindow(w: ClipWindow, bounds: TrimBounds, rules: { minSeconds: number; maxSeconds: number } = CLIP_RULES): string | null {
  const length = w.endSeconds - w.startSeconds;
  if (!Number.isFinite(length)) return "Start and end must be numbers.";
  if (w.startSeconds < bounds.minSeconds - 0.001) return "A clip can't start before the sermon does.";
  if (w.endSeconds > bounds.maxSeconds + 0.001) return "A clip can't end after the sermon does.";
  if (length < rules.minSeconds - 0.001) return `A clip must be at least ${formatClipLength(rules.minSeconds)} long.`;
  if (length > rules.maxSeconds + 0.001) {
    return `A clip can be at most ${formatClipLength(rules.maxSeconds)} long: YouTube Shorts and Instagram Reels stop there. This one is ${formatClipLength(length)}.`;
  }
  return null;
}

/**
 * The cut points next to each word: a start just before it and an end just after it, padded by `padBefore` and
 * `padAfter` (never into a neighbouring word). Sorted, as `words` is.
 */
export function wordEdges(words: Word[]): { starts: number[]; ends: number[] } {
  const spoken = words.filter((w) => w.text.trim());
  return {
    starts: spoken.map((w, i) => padBefore(w.startSeconds, spoken[i - 1]?.endSeconds ?? null)),
    ends: spoken.map((w, i) => padAfter(w.endSeconds, spoken[i + 1]?.startSeconds ?? null)),
  };
}

/** The padded cut just before (`start`) or just after (`end`) one of `words`. */
export function cutNextTo(words: Word[], word: Word, side: "start" | "end"): number {
  const spoken = words.filter((w) => w.text.trim());
  const i = spoken.indexOf(word);
  return side === "start"
    ? padBefore(word.startSeconds, spoken[i - 1]?.endSeconds ?? null)
    : padAfter(word.endSeconds, i >= 0 ? (spoken[i + 1]?.startSeconds ?? null) : null);
}

/** The value in sorted `points` nearest `t`, if it is within `toleranceSeconds`; otherwise `t`. */
export function snapTo(t: number, points: number[], toleranceSeconds: number): number {
  if (!points.length) return t;
  let lo = 0;
  let hi = points.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid]! < t) lo = mid + 1;
    else hi = mid;
  }
  let best = t;
  let bestD = toleranceSeconds;
  for (const i of [lo - 1, lo]) {
    const p = points[i];
    if (p != null && Math.abs(p - t) <= bestD) [best, bestD] = [p, Math.abs(p - t)];
  }
  return best;
}

/**
 * Snap a dragged window to word edges, then keep it valid. A start snaps to a word's start, an end to a word's
 * end; a moved window snaps whichever of its edges lands nearer a word.
 */
export function snapWindow(w: ClipWindow, edge: TrimEdge, edges: { starts: number[]; ends: number[] }, toleranceSeconds: number, bounds: TrimBounds): ClipWindow {
  if (edge === "start") return clampWindow({ ...w, startSeconds: snapTo(w.startSeconds, edges.starts, toleranceSeconds) }, edge, bounds);
  if (edge === "end") return clampWindow({ ...w, endSeconds: snapTo(w.endSeconds, edges.ends, toleranceSeconds) }, edge, bounds);
  const length = w.endSeconds - w.startSeconds;
  const ds = snapTo(w.startSeconds, edges.starts, toleranceSeconds) - w.startSeconds;
  const de = snapTo(w.endSeconds, edges.ends, toleranceSeconds) - w.endSeconds;
  const shift = ds === 0 ? de : de === 0 ? ds : Math.abs(ds) <= Math.abs(de) ? ds : de;
  return clampWindow({ startSeconds: w.startSeconds + shift, endSeconds: w.startSeconds + shift + length }, edge, bounds);
}

/** A word this little before a clip's start still counts as in the clip (and gets a caption). */
export const START_SLACK_SECONDS = 0.05;

/**
 * Up to `count` words before and after a cut at `t`, split the way `captionLines` decides what is in the clip:
 * at a start, a word starting up to `START_SLACK_SECONDS` before the cut is in; at an end, a word starting
 * before the cut is in.
 */
export function wordsAround(words: Word[], t: number, side: "start" | "end", count = 6): { before: Word[]; after: Word[] } {
  const spoken = words.filter((w) => w.text.trim());
  const cut = side === "start" ? t - START_SLACK_SECONDS : t;
  const i = spoken.findIndex((w) => w.startSeconds >= cut);
  const at = i < 0 ? spoken.length : i;
  return { before: spoken.slice(Math.max(0, at - count), at), after: spoken.slice(at, at + count) };
}

// ── Timeline zoom ──

export interface TimelineView {
  /** Horizontal scale. */
  pixelsPerSecond: number;
  /** Seconds at the left edge of the viewport. */
  scrollSeconds: number;
}

/** Zoomed out, the whole master fits the viewport; zoomed in, about one second does. */
export function zoomLimits(durationSeconds: number, viewportPx: number, closestSeconds = 1): { min: number; max: number } {
  const min = viewportPx / Math.max(durationSeconds, closestSeconds);
  return { min, max: Math.max(min, viewportPx / closestSeconds) };
}

/** Zoom by `factor` keeping the second under `anchorPx` (from the viewport's left) where it is. */
export function zoomAt(view: TimelineView, factor: number, anchorPx: number, durationSeconds: number, viewportPx: number): TimelineView {
  const { min, max } = zoomLimits(durationSeconds, viewportPx);
  const pps = Math.min(Math.max(view.pixelsPerSecond * factor, min), max);
  const anchorSeconds = view.scrollSeconds + anchorPx / view.pixelsPerSecond;
  const maxScroll = Math.max(0, durationSeconds - viewportPx / pps);
  return { pixelsPerSecond: pps, scrollSeconds: Math.min(Math.max(anchorSeconds - anchorPx / pps, 0), maxScroll) };
}

/** A view that shows `w` with half its length of context on each side. */
export function viewForWindow(w: ClipWindow, durationSeconds: number, viewportPx: number): TimelineView {
  const { min, max } = zoomLimits(durationSeconds, viewportPx);
  const span = (w.endSeconds - w.startSeconds) * 2;
  const pps = Math.min(Math.max(viewportPx / span, min), max);
  const visible = viewportPx / pps;
  const centre = (w.startSeconds + w.endSeconds) / 2;
  return { pixelsPerSecond: pps, scrollSeconds: Math.min(Math.max(centre - visible / 2, 0), Math.max(0, durationSeconds - visible)) };
}

/** Ruler step: the smallest "round" interval at least `minPx` apart at this zoom. */
export function rulerStep(pixelsPerSecond: number, minPx = 72): number {
  const steps = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800];
  return steps.find((s) => s * pixelsPerSecond >= minPx) ?? 3600;
}

const round = (n: number) => Math.round(n * 1000) / 1000;
