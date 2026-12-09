import type { CaptionLine } from "@studio/shared";

/**
 * Caption timing for every style. One rule: a time t becomes frame round(t * fps), fps being the source's. No style
 * computes its own timing; they all read `frameState`.
 *
 * Word starts follow `captionStates()` in apps/api/src/clips/captions.ts: word 0 starts with its line, the others
 * are clamped into the line. A line without usable word timings shows whole for its whole time.
 */

export interface TimedWord {
  /** Index over the whole clip. */
  index: number;
  /** As the caption line shows it. */
  text: string;
  start: number;
  startFrame: number;
  line: number;
}

export interface TimedLine {
  index: number;
  words: TimedWord[];
  startFrame: number;
  /** Exclusive. */
  endFrame: number;
}

export interface Timeline {
  fps: number;
  lines: TimedLine[];
  words: TimedWord[];
}

export function buildTimeline(captionLines: CaptionLine[], fps: number): Timeline {
  const toFrame = (s: number) => Math.round(s * fps);
  const words: TimedWord[] = [];
  const lines: TimedLine[] = captionLines
    .filter((l) => l.text.trim())
    .map((l, li) => {
      const texts = l.text.trim().split(/\s+/);
      const timed = l.words && l.words.length === texts.length;
      const ws = texts.map((text, k) => {
        // Untimed line: every word starts with the line.
        const start = !timed || k === 0 ? l.startSeconds : Math.min(Math.max(l.words![k]!, l.startSeconds), l.endSeconds);
        const w: TimedWord = { index: words.length, text, start, startFrame: toFrame(start), line: li };
        words.push(w);
        return w;
      });
      return { index: li, words: ws, startFrame: toFrame(l.startSeconds), endFrame: toFrame(l.endSeconds) };
    });
  // A line stays up at least one frame past its last word's start (a word starting 0.02 s before the line ends
  // would otherwise round to zero frames), but never into the next line.
  lines.forEach((l, i) => {
    const next = lines[i + 1]?.startFrame ?? Infinity;
    l.endFrame = Math.min(Math.max(l.endFrame, l.words.at(-1)!.startFrame + 1), next);
  });
  return { fps, lines, words };
}

export interface FrameState {
  line: TimedLine | null;
  /** Global index of the word being spoken: the last word of the line whose start frame has passed. */
  active: number | null;
  /** How many words of the line have started (active included). */
  revealed: number;
  /** Frames since the active word started, for entrance animations. */
  sinceActive: number;
}

/** A line is on screen in [startFrame, endFrame); word k is active from its start frame until word k+1's. */
export function frameState(t: Timeline, frame: number): FrameState {
  const line = t.lines.find((l) => frame >= l.startFrame && frame < l.endFrame) ?? null;
  if (!line) return { line: null, active: null, revealed: 0, sinceActive: 0 };
  let k = -1;
  for (let i = 0; i < line.words.length; i++) if (line.words[i]!.startFrame <= frame) k = i;
  if (k < 0) return { line, active: null, revealed: 0, sinceActive: 0 };
  const w = line.words[k]!;
  return { line, active: w.index, revealed: k + 1, sinceActive: frame - w.startFrame };
}

/**
 * How a style shows words. `whole`: the line, with the spoken word highlighted. `reveal`: the line grows a word at a
 * time (today's captions). `single`: only the spoken word.
 */
export type CaptionReveal = "whole" | "reveal" | "single";

/** What is on screen: global word indices, and the highlighted (spoken) word. */
export interface StyleState {
  shown: number[];
  active: number | null;
}

export function styleState(t: Timeline, reveal: CaptionReveal, frame: number): StyleState {
  const s = frameState(t, frame);
  if (!s.line) return { shown: [], active: null };
  if (reveal === "whole") return { shown: s.line.words.map((w) => w.index), active: s.active };
  if (reveal === "reveal") return { shown: s.line.words.slice(0, s.revealed).map((w) => w.index), active: s.active };
  return { shown: s.active == null ? [] : [s.active], active: s.active };
}
