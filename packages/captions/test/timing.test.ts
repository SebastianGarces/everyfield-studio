import { describe, expect, test } from "bun:test";
import type { CaptionLine } from "@studio/shared";
import { buildTimeline, CAPTION_STYLE_IDS, CAPTION_STYLES, type CaptionReveal, styleState } from "../src/index.ts";
import fixture from "./fixtures/clip-timings.json";

/**
 * Caption timing must not regress (ported from the Remotion demo's timing check). For every style and every frame,
 * what the style shows is compared with an expectation painted independently from the raw caption lines with
 * frame = round(t * fps); and each word's first frame must equal round(aligned start * fps): 0 frames off.
 */

const FPS = 30000 / 1001;

/** The independent expectation: which line and which word are on screen at each frame. */
function paint(lines: CaptionLine[], fps: number, frames: number) {
  const f = (t: number) => Math.round(t * fps);
  const lineAt = new Int32Array(frames).fill(-1);
  const activeAt = new Int32Array(frames).fill(-1);
  const first: number[] = [];
  let g = 0;
  lines.forEach((l, li) => {
    first.push(g);
    const n = l.text.split(" ").length;
    const start = (k: number) => (k === 0 ? l.startSeconds : Math.min(Math.max(l.words![k]!, l.startSeconds), l.endSeconds));
    // On screen from round(start); off at round(end), but never before one frame past its last word, never into the next line.
    const end = Math.min(Math.max(f(l.endSeconds), f(start(n - 1)) + 1), lines[li + 1] ? f(lines[li + 1]!.startSeconds) : frames);
    for (let x = f(l.startSeconds); x < end && x < frames; x++) lineAt[x] = li;
    for (let k = 0; k < n; k++) {
      const until = k + 1 < n ? f(start(k + 1)) : end;
      for (let x = f(start(k)); x < until && x < frames; x++) activeAt[x] = g + k;
    }
    g += n;
  });
  return (reveal: CaptionReveal, x: number) => {
    const li = lineAt[x]!;
    if (li < 0) return { shown: [] as number[], active: null as number | null };
    const a = activeAt[x]! >= 0 ? activeAt[x]! : null;
    const all = Array.from({ length: lines[li]!.text.split(" ").length }, (_, k) => first[li]! + k);
    if (reveal === "whole") return { shown: all, active: a };
    if (reveal === "reveal") return { shown: a == null ? [] : all.filter((i) => i <= a), active: a };
    return { shown: a == null ? [] : [a], active: a };
  };
}

function check(lines: CaptionLine[], aligned: number[], durationSeconds: number) {
  const frames = Math.round(durationSeconds * FPS);
  const t = buildTimeline(lines, FPS);
  const expected = paint(lines, FPS, frames);
  const out: Record<string, { mismatches: number; maxOffset: number }> = {};
  for (const id of CAPTION_STYLE_IDS) {
    const reveal = CAPTION_STYLES[id].reveal;
    let mismatches = 0;
    const firstFrame = new Array<number>(t.words.length).fill(-1);
    for (let x = 0; x < frames; x++) {
      const got = styleState(t, reveal, x);
      const exp = expected(reveal, x);
      if (got.active !== exp.active || got.shown.join() !== exp.shown.join()) mismatches++;
      // When a word first appears (reveal/single) or is first highlighted (whole line).
      const mark = reveal === "whole" ? (got.active == null ? [] : [got.active]) : got.shown;
      for (const i of mark) if (firstFrame[i]! < 0) firstFrame[i] = x;
    }
    const maxOffset = Math.max(...firstFrame.map((x, i) => Math.abs(x - Math.round(Math.max(0, aligned[i]!) * FPS))));
    out[id] = { mismatches, maxOffset };
  }
  return out;
}

describe("caption timing", () => {
  test("AC:caption-timing every style shows each word on round(aligned start * fps): 0 frames off, 0 mismatching frames (real clip timings)", () => {
    const lines = fixture.lines as CaptionLine[];
    expect(lines.flatMap((l) => l.text.split(" "))).toHaveLength(fixture.alignedStarts.length);
    const result = check(lines, fixture.alignedStarts, fixture.durationSeconds);
    expect(Object.keys(result)).toHaveLength(7);
    for (const [id, r] of Object.entries(result)) expect({ id, ...r }).toEqual({ id, mismatches: 0, maxOffset: 0 });
  });

  test("AC:caption-timing holds on generated timings: tight words, a word just before its line ends, lines back to back", () => {
    let seed = 7;
    const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    const lines: CaptionLine[] = [];
    const aligned: number[] = [];
    let t = 0.1;
    for (let li = 0; li < 40; li++) {
      const n = 1 + Math.floor(rand() * 6);
      const words: number[] = [];
      const start = t;
      for (let k = 0; k < n; k++) {
        words.push(Math.round(t * 100) / 100);
        aligned.push(words.at(-1)!);
        t += 0.02 + rand() * 0.5;
      }
      // Sometimes the line ends 0.02 s after its last word starts.
      const end = rand() < 0.3 ? words.at(-1)! + 0.02 : Math.round(t * 100) / 100;
      lines.push({ text: Array.from({ length: n }, (_, k) => `W${li}X${k}`).join(" "), startSeconds: Math.round(start * 100) / 100, endSeconds: end, words });
      t = Math.max(t, end) + (rand() < 0.5 ? 0 : rand() * 0.4);
    }
    const result = check(lines, aligned, t + 1);
    for (const [id, r] of Object.entries(result)) expect({ id, ...r }).toEqual({ id, mismatches: 0, maxOffset: 0 });
  });

  test("a line without usable word timings shows whole for its whole time, as the resvg pipeline does", () => {
    const t = buildTimeline([{ text: "ONE TWO THREE", startSeconds: 1, endSeconds: 2 }], FPS);
    const at = Math.round(1.5 * FPS);
    expect(styleState(t, "reveal", at).shown).toEqual([0, 1, 2]);
    expect(styleState(t, "reveal", Math.round(1 * FPS) - 1).shown).toEqual([]);
  });
});
