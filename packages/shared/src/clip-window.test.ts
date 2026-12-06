import { describe, expect, test } from "bun:test";
import { captionLines, checkWindow, clampWindow, CLIP_PAD_SECONDS, cutNextTo, padAfter, padBefore, snapWindow, type Word, wordEdges, wordsAround, zoomAt, zoomLimits } from "./clip-window.ts";

const bounds = { minSeconds: 10, maxSeconds: 200 };
const rules = { minSeconds: 30, maxSeconds: 60 };

describe("INV-clip-trim: a trimmed window stays inside the sermon and inside the length rules", () => {
  test.each([
    // [label, window, edge, expected]
    ["start dragged past the min length stops 30 s before the end", { startSeconds: 90, endSeconds: 100 }, "start", { startSeconds: 70, endSeconds: 100 }],
    ["start dragged past the max length stops 60 s before the end", { startSeconds: 20, endSeconds: 100 }, "start", { startSeconds: 40, endSeconds: 100 }],
    ["start dragged before the sermon stops at the sermon", { startSeconds: 2, endSeconds: 50 }, "start", { startSeconds: 10, endSeconds: 50 }],
    ["end dragged past the sermon stops at the sermon", { startSeconds: 150, endSeconds: 230 }, "end", { startSeconds: 150, endSeconds: 200 }],
    ["end dragged under the min length stops 30 s after the start", { startSeconds: 50, endSeconds: 60 }, "end", { startSeconds: 50, endSeconds: 80 }],
    ["a moved window keeps its length at the sermon's end", { startSeconds: 180, endSeconds: 225 }, "move", { startSeconds: 155, endSeconds: 200 }],
    ["a moved window keeps its length at the sermon's start", { startSeconds: 0, endSeconds: 45 }, "move", { startSeconds: 10, endSeconds: 55 }],
  ] as const)("%s", (_, w, edge, expected) => {
    expect(clampWindow(w, edge, bounds, rules)).toEqual(expected);
  });
});

test("BUG-#41 AC:CLIPS-TRIM a clip can be trimmed past 1:00 up to 3:00, and no further", () => {
  const sermon = { minSeconds: 0, maxSeconds: 2000 };
  expect(clampWindow({ startSeconds: 1075.5, endSeconds: 1183.9 }, "end", sermon)).toEqual({ startSeconds: 1075.5, endSeconds: 1183.9 });
  expect(clampWindow({ startSeconds: 1000, endSeconds: 1400 }, "end", sermon)).toEqual({ startSeconds: 1000, endSeconds: 1180 });
  expect(checkWindow({ startSeconds: 1000, endSeconds: 1179.9 }, sermon)).toBeNull();
  expect(checkWindow({ startSeconds: 1000, endSeconds: 1200 }, sermon)).toBe(
    "A clip can be at most 3:00 long: YouTube Shorts and Instagram Reels stop there. This one is 3:20.",
  );
});

describe("snapping a dragged edge to the transcript", () => {
  // "Grace finds us." at 40.0–41.4, a breath, "Every time." at 42.4–43.2.
  const words: Word[] = [
    { startSeconds: 40.0, endSeconds: 40.4, text: "Grace" },
    { startSeconds: 40.5, endSeconds: 40.9, text: "finds" },
    { startSeconds: 41.0, endSeconds: 41.4, text: "us." },
    { startSeconds: 42.4, endSeconds: 42.8, text: "Every" },
    { startSeconds: 42.9, endSeconds: 43.2, text: "time." },
  ];
  const edges = wordEdges(words);

  test("cut points pad each word but never reach into its neighbour", () => {
    // A 1 s breath leaves the full 0.4 s; 0.1 s between words leaves 0.05 s (the gap less the 0.05 s margin).
    expect(edges.starts).toEqual([39.6, 40.45, 40.95, 42, 42.85]);
    expect(edges.ends).toEqual([40.45, 40.95, 41.8, 42.85, 43.6]);
    expect(cutNextTo(words, words[3]!, "start")).toBe(42);
    expect(cutNextTo(words, words[2]!, "end")).toBe(41.8);
  });

  test("a start near a word snaps to just before it; out of reach it stays where it was dropped", () => {
    const w = { startSeconds: 42.1, endSeconds: 90 };
    expect(snapWindow(w, "start", edges, 0.3, bounds).startSeconds).toBe(42);
    expect(snapWindow(w, "start", edges, 0.05, bounds).startSeconds).toBe(42.1);
  });

  test("an end snaps to just after a word, and the result still obeys the length rules", () => {
    expect(snapWindow({ startSeconds: 0, endSeconds: 41.6 }, "end", edges, 0.3, { minSeconds: 0, maxSeconds: 200 }).endSeconds).toBe(41.8);
    // From 12, snapping 41.6 → 41.8 would be under 30 s: the length rule wins.
    expect(snapWindow({ startSeconds: 12, endSeconds: 41.6 }, "end", edges, 0.3, bounds).endSeconds).toBe(42);
  });

  test("a moved window snaps by whichever edge is nearer a word, keeping its length", () => {
    const moved = snapWindow({ startSeconds: 42.2, endSeconds: 82.2 }, "move", edges, 0.3, bounds);
    expect(moved).toEqual({ startSeconds: 42, endSeconds: 82 });
  });
});

describe("clip padding: 0.4 s around the words, never into a neighbouring word or past the sermon", () => {
  test("a normal gap gets the full pad", () => {
    // "…alone." ends at 50.0, a 1.2 s pause, "God is near." starts at 51.2.
    expect(padBefore(51.2, 50.0)).toBe(50.8); // CLIP_PAD_SECONDS before
    expect(padAfter(50.0, 51.2)).toBe(50.4);
    expect(CLIP_PAD_SECONDS).toBe(0.4);
  });

  test("a tight gap is clamped to the gap less the safety margin, and touching words get none", () => {
    // 0.25 s between words: 0.2 s of pad, ending 0.05 s short of the neighbour.
    expect(padBefore(51.25, 51.0)).toBe(51.05);
    expect(padAfter(51.0, 51.25)).toBe(51.2);
    // whisper often gives touching words (end == next start): the cut is on the word edge itself.
    expect(padBefore(807.71, 807.71)).toBe(807.71);
    expect(padAfter(808.72, 808.72)).toBe(808.72);
  });

  test("a clip at the sermon's edge stops at the edge", () => {
    // The sermon starts at 7.96 (after the opening clip) and ends at 2650.32 (before the closing clip).
    expect(padBefore(8.1, null, 7.96)).toBe(7.96);
    expect(padAfter(2650.2, null, 2650.32)).toBe(2650.32);
    // A word right on the edge is never cut into.
    expect(padBefore(7.96, null, 7.96)).toBe(7.96);
  });
});

test("BUG-trim-preview: the words shown as cut off at a start are exactly the ones the captions leave out", () => {
  // Nov 29: "him to speak", where whisper gave "to" only 40 ms; the start snaps to 698.71, just after "to" starts.
  const words: Word[] = [
    { startSeconds: 698.41, endSeconds: 698.67, text: "him" },
    { startSeconds: 698.67, endSeconds: 698.71, text: "to" },
    { startSeconds: 698.71, endSeconds: 699.04, text: "speak" },
  ];
  const { before, after } = wordsAround(words, 698.71, "start");
  expect(before.map((w) => w.text)).toEqual(["him"]);
  expect(after.map((w) => w.text)).toEqual(["to", "speak"]);
  expect(captionLines(words, 698.71, 730)[0]!.text).toBe("TO SPEAK");
});

describe("timeline zoom", () => {
  test("zooms from the whole service down to one second across the viewport", () => {
    expect(zoomLimits(2584, 1000)).toEqual({ min: 1000 / 2584, max: 1000 });
  });

  test("the second under the cursor stays under the cursor, and zoom stops at the limits", () => {
    const view = { pixelsPerSecond: 10, scrollSeconds: 100 };
    const zoomed = zoomAt(view, 4, 250, 2584, 1000); // cursor at 125 s
    expect(zoomed.pixelsPerSecond).toBe(40);
    expect(zoomed.scrollSeconds + 250 / zoomed.pixelsPerSecond).toBeCloseTo(125, 6);
    expect(zoomAt(view, 1e6, 250, 2584, 1000).pixelsPerSecond).toBe(1000);
    expect(zoomAt(view, 1e-6, 250, 2584, 1000)).toEqual({ pixelsPerSecond: 1000 / 2584, scrollSeconds: 0 });
  });
});
