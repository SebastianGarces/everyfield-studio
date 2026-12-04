import { CLIP_RULES, ENDS_SENTENCE, LEAD_IN_SECONDS, type Sentence, TAIL_SECONDS, toSentences, type Word } from "@studio/shared";

export { MAX_SENTENCE_SECONDS, type Sentence, toSentences, type Word } from "@studio/shared";

/**
 * Picks the clips a pastor would post: 30–60 s stretches that start on a strong opening line and end on a
 * finished sentence. Pure: words in, ranked windows out.
 */

export interface Candidate {
  startSeconds: number;
  endSeconds: number;
  words: Word[];
  score: number;
  /** Short reasons, best first, e.g. ["Opens with a question", "Ends on a full sentence"]. */
  reasons: string[];
  openingLine: string;
}

const norm = (w: string) => w.toLowerCase().replace(/[^a-z']/g, "");
/** Openers that lean on what came before: a clip starting here sounds cut off. */
const WEAK_OPENERS = new Set(["and", "so", "but", "or", "because", "um", "uh", "like", "well", "which", "then", "also", "anyway", "cause", "'cause"]);
const BACK_REFERENCES = new Set(["it", "this", "that", "these", "those", "he", "she", "they", "him", "them", "there"]);
/** Openers that speak to the listener or make a claim: what a hook usually sounds like. */
const STRONG_OPENERS = new Set(["you", "your", "god", "jesus", "what", "why", "how", "if", "when", "here's", "never", "every", "don't", "some", "the", "we", "i", "listen", "imagine", "church"]);
const FILLERS = new Set(["um", "uh", "umm", "uhh", "er"]);
/**
 * Words a church never wants burned into a clip. Speech-to-text makes them out of names: "Micah the Moreshite"
 * came out as "the more shite" (Nov 29 service). A window with one is never picked; the pastor can still fix the
 * caption and keep that moment by hand. Only unambiguous words: "ass", "hell" and "damn" are in the Bible.
 */
const PROFANE = new Set(["shit", "shite", "shits", "shitty", "bullshit", "fuck", "fucking", "fucked", "fucker", "motherfucker", "bitch", "asshole", "cunt"]);
export const hasProfanity = (words: Word[]) => words.some((w) => PROFANE.has(norm(w.text)));

export interface PickOptions {
  /** Only words inside this range of the master are used (the sermon, not the opening/closing clips). */
  withinStartSeconds?: number;
  withinEndSeconds?: number;
  minSeconds?: number;
  maxSeconds?: number;
  maxCount?: number;
  /** Cut sentences longer than this at their largest pause (see `MAX_SENTENCE_SECONDS`). */
  maxSentenceSeconds?: number;
  /** Seconds kept clear between two picked clips. */
  spacingSeconds?: number;
}

const LEAD_IN = LEAD_IN_SECONDS;
const TAIL = TAIL_SECONDS;

export function scoreWindow(sentences: Sentence[], nextWordStart: number | null, prevWordEnd: number | null): Omit<Candidate, "startSeconds" | "endSeconds"> {
  const words = sentences.flatMap((s) => s.words);
  const first = sentences[0]!;
  const last = sentences.at(-1)!;
  const reasons: [number, string][] = [];
  let score = 0;

  // Opening line.
  const firstWords = first.words.map((w) => norm(w.text));
  const opener = firstWords[0] ?? "";
  if (WEAK_OPENERS.has(opener)) score -= 1.5;
  else if (BACK_REFERENCES.has(opener)) score -= 0.6;
  else if (STRONG_OPENERS.has(opener)) {
    score += 0.6;
    reasons.push([0.6, "Opens with a strong line"]);
  }
  if (/\?["'”’)]*$/.test(first.text)) {
    score += 0.8;
    reasons.push([0.8, "Opens with a question"]);
  }
  const n = first.words.length;
  if (n >= 5 && n <= 20) score += 0.5;
  else if (n < 3) score -= 0.5;
  else if (n > 30) score -= 0.4;
  // A clean cut in: a breath before the first word.
  if (prevWordEnd == null || first.startSeconds - prevWordEnd >= 0.3) score += 0.3;

  // Ending.
  if (ENDS_SENTENCE.test(last.text)) {
    score += 1;
    reasons.push([0.9, "Ends on a full sentence"]);
  } else score -= 1;
  if (nextWordStart == null || nextWordStart - last.endSeconds >= 0.4) score += 0.4;
  if (WEAK_OPENERS.has(norm(last.words.at(-1)!.text))) score -= 1;

  // Pacing: steady speech, no long dead air inside.
  const span = last.endSeconds - first.startSeconds;
  const wps = words.length / span;
  if (wps >= 1.8 && wps <= 4.2) score += 0.4;
  let longestGap = 0;
  for (let i = 1; i < words.length; i++) longestGap = Math.max(longestGap, words[i]!.startSeconds - words[i - 1]!.endSeconds);
  if (longestGap > 2.5) score -= 0.8;
  const fillers = words.filter((w) => FILLERS.has(norm(w.text))).length;
  score -= 0.2 * fillers;

  // Length: near the ideal reads as a complete thought without dragging.
  score -= Math.abs(span - CLIP_RULES.idealSeconds) / 30;

  return {
    words,
    score: Math.round(score * 1000) / 1000,
    reasons: reasons.sort((a, b) => b[0] - a[0]).map(([, r]) => r),
    openingLine: first.text,
  };
}

/** The words a clip may use: inside the sermon range, non-empty, in time order. */
export function usableWords(words: Word[], opts: Pick<PickOptions, "withinStartSeconds" | "withinEndSeconds"> = {}): Word[] {
  const lo = opts.withinStartSeconds ?? -Infinity;
  const hi = opts.withinEndSeconds ?? Infinity;
  return words.filter((w) => w.startSeconds >= lo && w.endSeconds <= hi && w.text.trim()).sort((a, b) => a.startSeconds - b.startSeconds);
}

/**
 * The cut points of a clip from sentence `i` through sentence `j`: padded so no consonant or breath is lost,
 * never into a neighbouring sentence or outside [lo, hi].
 */
export function windowBounds(sentences: Sentence[], i: number, j: number, lo = -Infinity, hi = Infinity): { startSeconds: number; endSeconds: number } {
  const prevEnd = i > 0 ? sentences[i - 1]!.endSeconds : -Infinity;
  const nextStart = sentences[j + 1]?.startSeconds ?? Infinity;
  return {
    startSeconds: round(Math.max(lo, sentences[i]!.startSeconds - LEAD_IN, prevEnd)),
    endSeconds: round(Math.min(hi, sentences[j]!.endSeconds + TAIL, nextStart - 0.05)),
  };
}

/** Every 30–60 s window that starts and ends on sentence edges, ranked best first. */
export function candidates(words: Word[], opts: PickOptions = {}): Candidate[] {
  const lo = opts.withinStartSeconds ?? -Infinity;
  const hi = opts.withinEndSeconds ?? Infinity;
  const min = opts.minSeconds ?? CLIP_RULES.minSeconds;
  const max = opts.maxSeconds ?? CLIP_RULES.maxSeconds;
  const sentences = toSentences(usableWords(words, opts), opts.maxSentenceSeconds);
  const profane = sentences.map((s) => hasProfanity(s.words));
  const out: Candidate[] = [];
  for (let i = 0; i < sentences.length; i++) {
    const prevEnd = i > 0 ? sentences[i - 1]!.endSeconds : null;
    for (let j = i; j < sentences.length; j++) {
      // Every longer window from i holds this sentence too.
      if (profane[j]) break;
      const nextStart = sentences[j + 1]?.startSeconds ?? null;
      const { startSeconds, endSeconds } = windowBounds(sentences, i, j, lo, hi);
      const length = endSeconds - startSeconds;
      if (length > max) break;
      if (length < min) continue;
      const scored = scoreWindow(sentences.slice(i, j + 1), nextStart, prevEnd);
      out.push({ startSeconds, endSeconds, ...scored });
    }
  }
  return out.sort((a, b) => b.score - a.score || a.startSeconds - b.startSeconds);
}

/**
 * The best non-overlapping windows, in sermon order. Up to `maxCount` (5). When fewer than `minCount` (3) fit,
 * it tries again with more places to cut (sentences cut at pauses every 8 s, no gap between clips) before
 * settling for fewer: a short sermon can only hold so many 30 s clips.
 */
export function pickClips(words: Word[], opts: PickOptions = {}): Candidate[] {
  const strict = greedy(words, opts);
  if (strict.length >= CLIP_RULES.minCount) return strict;
  const relaxed = greedy(words, { maxSentenceSeconds: 8, spacingSeconds: 0, ...opts });
  return relaxed.length > strict.length ? relaxed : strict;
}

function greedy(words: Word[], opts: PickOptions): Candidate[] {
  const maxCount = opts.maxCount ?? CLIP_RULES.maxCount;
  const gap = opts.spacingSeconds ?? 1;
  const chosen: Candidate[] = [];
  for (const c of candidates(words, opts)) {
    if (chosen.length >= maxCount) break;
    if (chosen.some((x) => c.startSeconds < x.endSeconds + gap && c.endSeconds > x.startSeconds - gap)) continue;
    chosen.push(c);
  }
  return chosen.sort((a, b) => a.startSeconds - b.startSeconds);
}

/** A title from the opening line: the first ~8 words, no trailing comma. */
export function clipTitle(openingLine: string): string {
  const words = openingLine.trim().split(/\s+/);
  const short = words.slice(0, 8).join(" ").replace(/[,;:–-]+$/, "");
  return words.length > 8 ? `${short}…` : short;
}

const round = (n: number) => Math.round(n * 1000) / 1000;
