import { describe, expect, test } from "bun:test";
import { cameraNumber, cheapestChain, clockGaps, findOverlap, orderParts, type PartFacts, parseCreationTime, parseTimecode, type SeamEvidence } from "./order.ts";

/** Files given to Studio as `given` (indices into the true recording order). */
function recording(n: number, opts: { names?: string[]; clock?: boolean; modified?: number[]; durations?: number[] } = {}): PartFacts[] {
  const start = Date.parse("2026-11-29T15:00:00Z");
  let t = start;
  return Array.from({ length: n }, (_, k) => {
    const d = opts.durations?.[k] ?? 600;
    const p: PartFacts = {
      id: `true-${k}`,
      name: opts.names?.[k] ?? `clip-${String.fromCharCode(97 + k)}.mp4`,
      durationSeconds: d,
      createdAtMs: opts.clock ? t : null,
      timecodeSeconds: null,
      modifiedAtMs: opts.modified?.[k] ?? null,
    };
    t += d * 1000;
    return p;
  });
}

/** Seams for files in true order: each file's end matches the next file's start (`continues`), all else unlike. */
function seams(n: number, opts: { continues?: number; unlike?: number; overlaps?: Record<number, number> } = {}): SeamEvidence {
  const picture = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? null : j === i + 1 ? (opts.continues ?? 0.5) : (opts.unlike ?? 20))));
  const overlap = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => (j === i + 1 && opts.overlaps?.[i] ? { seconds: opts.overlaps[i]!, correlation: 0.99 } : null)),
  );
  return { picture, overlap, motion: { start: picture.map(() => 0.4), end: picture.map(() => 0.4) } };
}

/** Hand the files over in `given` order (seams re-indexed to match). */
function shuffle(parts: PartFacts[], s: SeamEvidence, given: number[]) {
  return {
    parts: given.map((k) => parts[k]!),
    seams: {
      picture: given.map((i) => given.map((j) => s.picture[i]![j]!)),
      overlap: given.map((i) => given.map((j) => s.overlap[i]![j]!)),
      motion: { start: given.map((k) => s.motion.start[k]!), end: given.map((k) => s.motion.end[k]!) },
    },
  };
}

const ids = (r: ReturnType<typeof orderParts>) => r.parts.map((p) => p.id);
const TRUE5 = ["true-0", "true-1", "true-2", "true-3", "true-4"];

describe("ordering a recording's files", () => {
  test("AC:MULTI-ORDER-001 camera numbering is read the way each camera writes it", () => {
    const sorted = (names: string[]) => [...names].sort((a, b) => {
      const ka = cameraNumber(a)!.key;
      const kb = cameraNumber(b)!.key;
      for (let i = 0; i < Math.max(ka.length, kb.length); i++) if ((ka[i] ?? -1) !== (kb[i] ?? -1)) return (ka[i] ?? -1) - (kb[i] ?? -1);
      return 0;
    });
    // GoPro: chapter digits come first in the name but the video number decides.
    expect(sorted(["GX020046.MP4", "GX010046.MP4", "GX020045.MP4", "GX010045.MP4"])).toEqual(["GX010045.MP4", "GX020045.MP4", "GX010046.MP4", "GX020046.MP4"]);
    expect(sorted(["GP010045.MP4", "GOPR0045.MP4"])).toEqual(["GOPR0045.MP4", "GP010045.MP4"]);
    expect(sorted(["C0010.MP4", "C0002.MP4", "C0009.MP4"])).toEqual(["C0002.MP4", "C0009.MP4", "C0010.MP4"]);
    expect(sorted(["Sermon part 10.mov", "Sermon part 2.mov"])).toEqual(["Sermon part 2.mov", "Sermon part 10.mov"]);
    expect(cameraNumber("MVI_0012.MOV")!.label).toBe("0012");
    expect(cameraNumber("sermon.mp4")).toBeNull();
  });

  test("AC:MULTI-ORDER-002 the camera clock orders the files, and matching seams make it certain", () => {
    const parts = recording(5, { clock: true });
    const given = shuffle(parts, seams(5), [3, 0, 4, 1, 2]);
    const r = orderParts(given.parts, given.seams);
    expect(ids(r)).toEqual(TRUE5);
    expect(r.confidence).toBe("high");
    expect(r.summary).toContain("camera clock");
    expect(r.parts.map((p) => p.gapSeconds)).toEqual([null, 0, 0, 0, 0]);
  });

  test("AC:MULTI-ORDER-003 with no seams to go on, file numbers order the files at medium confidence, dates at low", () => {
    const flat = seams(5, { continues: 20 });
    const numbered = recording(5, { names: ["C0001.MP4", "C0002.MP4", "C0003.MP4", "C0004.MP4", "C0005.MP4"] });
    const byNumber = shuffle(numbered, flat, [4, 2, 0, 1, 3]);
    const r = orderParts(byNumber.parts, byNumber.seams);
    expect(ids(r)).toEqual(TRUE5);
    expect(r.confidence).toBe("medium");
    expect(r.parts[2]!.reason).toBe("Its file number (0003) comes after C0002.MP4's.");

    const dated = recording(5, { modified: [100, 200, 300, 400, 500] });
    const byDate = shuffle(dated, flat, [1, 4, 0, 3, 2]);
    const d = orderParts(byDate.parts, byDate.seams);
    expect(ids(d)).toEqual(TRUE5);
    expect(d.confidence).toBe("low");
  });

  test("AC:MULTI-ORDER-004 seams that chain every file win over wrong file numbers and dates", () => {
    // Names and dates handed over shuffled: both point at the wrong order.
    const parts = recording(5, { names: ["part03.mp4", "part00.mp4", "part04.mp4", "part01.mp4", "part02.mp4"], modified: [5, 1, 4, 2, 3] });
    const given = shuffle(parts, seams(5), [2, 4, 1, 0, 3]);
    const r = orderParts(given.parts, given.seams);
    expect(ids(r)).toEqual(TRUE5);
    expect(r.confidence).toBe("high");
    expect(r.summary).toBe("Ordered by where each file's picture continues from the last. The file numbers and file dates disagree, so Studio went with the picture.");
    expect(r.parts[1]!.reason).toStartWith("Its first frame continues from the end of part03.mp4.");
  });

  test("AC:MULTI-ORDER-005 a sound overlap is found, reported and handed to the join to trim", () => {
    const parts = recording(3);
    const given = shuffle(parts, seams(3, { continues: 30, overlaps: { 1: 4.25 } }), [2, 1, 0]);
    const r = orderParts(given.parts, given.seams);
    // Only one seam is certain, so the rest of the order isn't: but the overlap travels with its pair.
    const k = ids(r).indexOf("true-2");
    expect(ids(r)[k - 1]).toBe("true-1");
    expect(r.parts[k]!.overlapSeconds).toBe(4.25);
    expect(r.parts[k]!.reason).toBe("Its first 4.3 s repeat the end of clip-b.mp4; the join trims them.");
  });

  test("AC:MULTI-ORDER-006 when the seams contradict the camera clock, the clock stands and the pastor is asked to check", () => {
    const parts = recording(3, { clock: true });
    // The seams say 0 → 2 → 1.
    const s = seams(3, { unlike: 20 });
    s.picture[0]![1] = 20;
    s.picture[0]![2] = 0.4;
    s.picture[2]![1] = 0.4;
    s.picture[1]![2] = 20;
    const r = orderParts(parts, s);
    expect(ids(r)).toEqual(["true-0", "true-1", "true-2"]);
    expect(r.summary).toContain("Check it");
    expect(r.confidence).toBe("low");
  });

  test("INV-order: cheapest chain respects ranks and finds the cheapest path", () => {
    const c = [
      [0, 1, 9, 9],
      [9, 0, 1, 9],
      [9, 9, 0, 1],
      [9, 9, 9, 0],
    ];
    expect(cheapestChain(4, (i, j) => c[i]![j]!)).toEqual([0, 1, 2, 3]);
    // Rank forces 3 first: the rest still chain cheaply.
    expect(cheapestChain(4, (i, j) => c[i]![j]!, [1, 1, 1, 0])).toEqual([3, 0, 1, 2]);
  });

  test("INV-order: a recording of the most files allowed orders every file exactly once", () => {
    // Past 31 files a 32-bit placed-mask wraps; ranks put them in reverse so the greedy chain must follow them.
    const n = 40;
    const order = cheapestChain(n, (i, j) => (j === i + 1 ? 0 : 1), Array.from({ length: n }, (_, k) => n - k));
    expect(order).toEqual(Array.from({ length: n }, (_, k) => n - 1 - k));
  });

  test("INV-order: gaps by the camera clock, whether it stamps a file's start or its end", () => {
    const parts = recording(3, { clock: true, durations: [600, 600, 300] });
    parts[2]!.createdAtMs! += 12_000; // 12 s not recorded before the third file
    expect(clockGaps(parts)).toEqual([null, 0, 12]);
    const atEnd = parts.map((p) => ({ ...p, createdAtMs: p.createdAtMs! + p.durationSeconds * 1000 }));
    expect(clockGaps(atEnd)).toEqual([null, 0, 12]);
  });

  test("INV-order: timecode and creation time parsing", () => {
    expect(parseTimecode("10:42:13:15", 30)).toBeCloseTo(38533.5);
    expect(parseTimecode("10:42:13;15", 30000 / 1001)).toBeCloseTo(38533.5);
    expect(parseTimecode("garbage", 30)).toBeNull();
    expect(parseCreationTime("2026-11-29T15:02:11.000000Z")).toBe(Date.parse("2026-11-29T15:02:11Z"));
    expect(parseCreationTime("1970-01-01T00:00:00.000000Z")).toBeNull();
  });

  test("INV-order: cross-correlation measures an overlap to the sample, and ignores contiguous files and silence", () => {
    const rate = 8000;
    let seed = 7;
    const random = () => {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      return (seed >>> 0) / 2 ** 32;
    };
    const noise = Float32Array.from({ length: rate * 20 }, () => (random() - 0.5) * 0.4);
    const fileA = noise.subarray(0, rate * 10); // 0–10 s
    const overlapping = noise.subarray(Math.round(rate * 6.5)); // starts 3.5 s before A ends
    const contiguous = noise.subarray(rate * 10); // starts where A ends
    const tail = fileA.subarray(fileA.length - rate * 8);
    expect(findOverlap(tail, overlapping, rate)!.seconds).toBeCloseTo(3.5, 3);
    expect(findOverlap(tail, contiguous, rate)).toBeNull();
    expect(findOverlap(tail, new Float32Array(rate * 2), rate)).toBeNull();
  });

  test("INV-order: a sound that repeats (a steady tone, a hum, a held chord) is no overlap: it matches everywhere", () => {
    const rate = 8000;
    let seed = 11;
    const random = () => {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      return (seed >>> 0) / 2 ** 32;
    };
    // A 330 Hz tone over quiet room noise: two files cut from it, the second starting where the first ends.
    const take = Float32Array.from({ length: rate * 20 }, (_, n) => 0.12 * Math.sin((2 * Math.PI * 330 * n) / rate) + (random() - 0.5) * 0.05);
    const tail = take.subarray(rate * 2, rate * 10);
    const next = take.subarray(rate * 10);
    expect(findOverlap(tail, next, rate)).toBeNull();
  });
});
