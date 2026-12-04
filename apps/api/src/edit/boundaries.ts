import type { BoundaryMethod, TimelineRegion } from "@studio/shared";
import type { AudioAnalysis } from "./analysis.ts";
import type { TranscriptSegment } from "./transcriber.ts";

/**
 * Where the sermon starts and ends in a raw service recording.
 *
 * Audio pass: a sermon is the longest stretch of speech. Speech regions join into one block across pauses
 * and short music stings; a run of music longer than `musicBreakSeconds` (a worship song) or a silence longer
 * than `silenceBreakSeconds` ends the block. The block with the most speech wins, so worship songs and
 * announcements that a song separates from the sermon fall outside it.
 *
 * Transcript pass (when a local transcriber is available): snap both ends to whole sentences so the first and
 * last sentences are kept, and move the start past announcements spoken in the same block.
 */

export interface Boundaries {
  startSeconds: number;
  endSeconds: number;
  method: BoundaryMethod;
}

export interface DetectOptions {
  musicBreakSeconds?: number;
  silenceBreakSeconds?: number;
  /** Silence kept before the first word and after the last one. */
  leadSeconds?: number;
  tailSeconds?: number;
}

export function detectSermon(analysis: AudioAnalysis, opts: DetectOptions = {}): Boundaries {
  const musicBreak = opts.musicBreakSeconds ?? 8;
  const silenceBreak = opts.silenceBreakSeconds ?? 45;
  const lead = opts.leadSeconds ?? 0.5;
  const tail = opts.tailSeconds ?? 0.75;
  const { timeline, durationSeconds } = analysis;
  const whole: Boundaries = { startSeconds: 0, endSeconds: durationSeconds, method: "whole-recording" };

  type Block = { first: number; last: number; speech: number };
  const blocks: Block[] = [];
  let cur: Block | null = null;
  for (let i = 0; i < timeline.length; i++) {
    const r = timeline[i]!;
    const len = r.endSeconds - r.startSeconds;
    if (r.kind === "speech") {
      if (cur) {
        cur.last = i;
        cur.speech += len;
      } else {
        cur = { first: i, last: i, speech: len };
        blocks.push(cur);
      }
    } else if (cur && ((r.kind === "music" && len > musicBreak) || (r.kind === "silence" && len > silenceBreak))) {
      cur = null;
    }
  }
  if (blocks.length === 0) return whole;
  const best = blocks.reduce((a, b) => (b.speech > a.speech ? b : a));
  const first = timeline[best.first]!;
  const last = timeline[best.last]!;
  const before = timeline[best.first - 1];
  const after = timeline[best.last + 1];

  // Next to silence, keep a short lead-in/tail. Next to music, give a little extra so a word that overlaps the
  // label boundary is not clipped; the transcript pass tightens this when it can.
  const startSeconds = before?.kind === "music" ? first.startSeconds - lead : startOfSoundAfter(analysis, first.startSeconds) - lead;
  const endSeconds = after?.kind === "music" ? last.endSeconds + lead : endOfSoundBefore(analysis, last.endSeconds) + tail;
  return {
    startSeconds: clamp(round(startSeconds), 0, durationSeconds),
    endSeconds: clamp(round(endSeconds), 0, durationSeconds),
    method: "audio",
  };
}

/** The first moment after `t` that is not inside a silence. */
function startOfSoundAfter({ silences }: AudioAnalysis, t: number): number {
  const s = silences.find((x) => x.startSeconds <= t && x.endSeconds > t);
  return s ? s.endSeconds : t;
}

/** The last moment before `t` that is not inside a silence. */
function endOfSoundBefore({ silences }: AudioAnalysis, t: number): number {
  const s = silences.find((x) => x.startSeconds < t && x.endSeconds >= t);
  return s ? s.startSeconds : t;
}

// Cue words. Lower case, matched on word boundaries against each transcript segment.
const ANNOUNCEMENT_CUES = [
  "announcement", "announcements", "sign up", "signup", "register", "registration", "this week", "next sunday",
  "next week", "connect card", "small group", "small groups", "give online", "giving", "tithe", "offering",
  "kids ministry", "youth group", "potluck", "parking", "welcome to", "good morning everyone", "if you're new",
];
const SERMON_START_CUES = [
  "turn with me", "turn in your bible", "turn in your bibles", "open your bible", "open your bibles", "our text",
  "the text today", "the scripture", "our scripture", "we're in the book of", "if you have your bible",
  "let's read", "read with me", "this morning we", "today we're", "series",
];
const AFTER_SERMON_CUES = [
  "before you go", "before you leave", "you're dismissed", "you are dismissed", "see you next week",
  "have a great week", "as the band comes", "as the team comes", "announcement", "announcements",
];

const hasCue = (text: string, cues: string[]) => {
  const t = ` ${text.toLowerCase().replace(/[^a-z' ]+/g, " ").replace(/\s+/g, " ")} `;
  return cues.some((c) => t.includes(` ${c} `));
};

export interface RefineOptions {
  /** How far into the sermon to look for announcements, and how far from the end for closing remarks. */
  headSeconds?: number;
  tailWindowSeconds?: number;
  /** The most a sentence snap may move a boundary outward. */
  maxSnapSeconds?: number;
}

export function refineWithTranscript(audio: Boundaries, segments: TranscriptSegment[], opts: RefineOptions = {}): Boundaries {
  const head = opts.headSeconds ?? 600;
  const tailWindow = opts.tailWindowSeconds ?? 300;
  const maxSnap = opts.maxSnapSeconds ?? 5;
  const segs = segments.filter((s) => s.text.trim() && s.endSeconds > s.startSeconds).sort((a, b) => a.startSeconds - b.startSeconds);
  const inside = segs.filter((s) => s.endSeconds > audio.startSeconds && s.startSeconds < audio.endSeconds);
  if (inside.length === 0) return audio;

  let start = audio.startSeconds;
  let end = audio.endSeconds;

  // Announcements in the same block as the sermon: start after the last one, at a sermon cue if there is one.
  const headSegs = inside.filter((s) => s.startSeconds < audio.startSeconds + head);
  const firstSermonCue = headSegs.findIndex((s) => hasCue(s.text, SERMON_START_CUES));
  const searchUntil = firstSermonCue >= 0 ? firstSermonCue : headSegs.length;
  let lastAnnouncement = -1;
  for (let i = 0; i < searchUntil; i++) if (hasCue(headSegs[i]!.text, ANNOUNCEMENT_CUES)) lastAnnouncement = i;
  if (firstSermonCue >= 0 && lastAnnouncement >= 0) start = headSegs[firstSermonCue]!.startSeconds - 0.25;
  else if (lastAnnouncement >= 0 && headSegs[lastAnnouncement + 1]) start = headSegs[lastAnnouncement + 1]!.startSeconds - 0.25;

  // Closing remarks after the sermon: end before the first one in the last few minutes.
  const tailSegs = inside.filter((s) => s.startSeconds > audio.endSeconds - tailWindow && s.startSeconds > start + head / 2);
  const closing = tailSegs.findIndex((s) => hasCue(s.text, AFTER_SERMON_CUES));
  if (closing > 0) end = tailSegs[closing - 1]!.endSeconds + 0.4;

  // Whole sentences: never start or end inside a segment.
  const firstSeg = segs.find((s) => s.endSeconds > start);
  if (firstSeg && firstSeg.startSeconds < start && start - firstSeg.startSeconds <= maxSnap) start = firstSeg.startSeconds - 0.25;
  const lastSeg = [...segs].reverse().find((s) => s.startSeconds < end);
  if (lastSeg && lastSeg.endSeconds > end && lastSeg.endSeconds - end <= maxSnap) end = lastSeg.endSeconds + 0.4;

  return { startSeconds: Math.max(0, round(start)), endSeconds: round(end), method: "audio+transcript" };
}

/** The timeline clipped for display, unchanged regions otherwise. */
export function regionsBetween(timeline: TimelineRegion[], a: number, b: number): TimelineRegion[] {
  return timeline.filter((r) => r.endSeconds > a && r.startSeconds < b);
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const round = (n: number) => Math.round(n * 1000) / 1000;
