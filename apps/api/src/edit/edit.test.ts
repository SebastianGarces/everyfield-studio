import { describe, expect, test } from "bun:test";
import { type AudioAnalysis, analyzeLevels, sermonSilences } from "./analysis.ts";
import { type Boundaries, detectSermon, refineWithTranscript } from "./boundaries.ts";
import { planEdit } from "./plan.ts";
import { parseWhisperCppJson } from "./transcriber.ts";

describe("INV-timecode: pause shortening", () => {
  test("AC:EDIT-3 a 2.5 s pause becomes a 0.7 s beat; shorter pauses are untouched", () => {
    const silences = [
      { startSeconds: 20, endSeconds: 22.5 }, // long: cut 20.35–22.15
      { startSeconds: 30, endSeconds: 31.2 }, // 1.2 s: kept as is
      { startSeconds: 40, endSeconds: 41.5 }, // exactly 1.5 s: shortened
    ];
    const plan = planEdit(silences, 10, 50);
    expect(plan.keeps).toEqual([
      { startSeconds: 0, endSeconds: 10.35 },
      { startSeconds: 12.15, endSeconds: 30.35 },
      { startSeconds: 31.15, endSeconds: 40 },
    ]);
    expect(plan.pausesShortened).toBe(2);
    expect(plan.removedSeconds).toBeCloseTo(1.8 + 0.8, 3);
    const kept = plan.keeps.reduce((n, k) => n + k.endSeconds - k.startSeconds, 0);
    expect(kept + plan.removedSeconds).toBeCloseTo(40, 3); // nothing lost or doubled
  });

  test("a pause at the very start or end is trimmed on its inner side only, and pauses outside the sermon are ignored", () => {
    const plan = planEdit(
      [
        { startSeconds: 0, endSeconds: 9 }, // before the sermon
        { startSeconds: 9, endSeconds: 12 }, // straddles the start
        { startSeconds: 48, endSeconds: 60 }, // straddles the end
      ],
      10,
      50,
    );
    expect(plan.keeps).toEqual([{ startSeconds: 1.65, endSeconds: 38.35 }]);
    expect(plan.pausesShortened).toBe(2);
  });
});

describe("transcript boundary refinement", () => {
  const audio: Boundaries = { startSeconds: 100, endSeconds: 2000, method: "audio" };
  const seg = (startSeconds: number, endSeconds: number, text: string) => ({ startSeconds, endSeconds, text });

  test("AC:EDIT-2 starts after announcements in the same block, at the sermon's first sentence", () => {
    const refined = refineWithTranscript(audio, [
      seg(100, 104, "Good morning everyone, a few announcements."),
      seg(104, 109, "Sign up for small groups in the lobby this week."),
      seg(111, 116, "Turn with me to Micah chapter seven."),
      seg(116, 120, "Who is a God like you?"),
      seg(1990, 1999.5, "And that is the hope we have. Amen."),
    ]);
    expect(refined.startSeconds).toBeCloseTo(110.75, 2);
    expect(refined.method).toBe("audio+transcript");
  });

  test("AC:EDIT-2 a sermon that mentions \"this week\" minutes in is not cut to after it (seen on real footage)", () => {
    const audio: Boundaries = { startSeconds: 8.2, endSeconds: 180, method: "audio" };
    const refined = refineWithTranscript(audio, [
      seg(9.9, 12, "We are going to be in the book of Micah."),
      seg(38.5, 42, "A nation can be wealthy and spiritually bankrupt."),
      seg(169.1, 170.4, "I didn't do that study this week."),
      seg(177, 180, "But I am going to ask you to commit this one to memory."),
    ]);
    expect(refined.startSeconds).toBeLessThan(10);
    expect(refined.endSeconds).toBeGreaterThan(179);
  });

  test("AC:EDIT-2 never cuts the first or last sentence: ends snap outward to whole segments", () => {
    const refined = refineWithTranscript({ startSeconds: 101, endSeconds: 1999, method: "audio" }, [
      seg(100.2, 104, "Who is a God like you?"),
      seg(1995, 2001, "Go in peace. Amen."),
    ]);
    expect(refined.startSeconds).toBeCloseTo(99.95, 2);
    expect(refined.endSeconds).toBeCloseTo(2001.4, 2);
  });

  test("AC:EDIT-2 ends before closing announcements after the sermon", () => {
    const refined = refineWithTranscript(audio, [
      seg(100, 105, "Turn with me to Micah seven."),
      seg(1900, 1910, "He will again have compassion on us. Amen."),
      seg(1912, 1920, "Before you go, a couple of announcements."),
    ]);
    expect(refined.endSeconds).toBeCloseTo(1910.4, 2);
  });
});

describe("transcript refinement never cuts sermon minutes on a stray cue phrase", () => {
  // A 45-minute sermon the audio pass found at 1000–3700 s: one 8 s sentence after another, 0.5 s apart.
  const audio: Boundaries = { startSeconds: 1000, endSeconds: 3700, method: "audio" };
  const sermon = (lines: Record<number, string>) => {
    const out: { startSeconds: number; endSeconds: number; text: string }[] = [];
    for (let t = 1000.5; t + 8 <= 3699.5; t += 8.5) {
      const at = Object.keys(lines).map(Number).find((k) => k >= t && k < t + 8.5);
      out.push({ startSeconds: t, endSeconds: t + 8, text: at !== undefined ? lines[at]! : "And so the promise holds for us as it did for them." });
    }
    return out;
  };

  test("AC:EDIT-2 case A: 'this week' 6:45 into the sermon does not move the start", () => {
    const refined = refineWithTranscript(audio, sermon({ 1405: "Some of you this week are walking through something hard." }));
    expect(refined.startSeconds).toBeLessThanOrEqual(1000.5);
    expect(refined.endSeconds).toBeGreaterThanOrEqual(3699);
  });

  test("AC:EDIT-2 case B: 'before you go' 4 minutes from the end does not move the end", () => {
    const refined = refineWithTranscript(audio, sermon({ 3465: "Before you go home today, hear this one more time." }));
    expect(refined.endSeconds).toBeGreaterThanOrEqual(3699);
    expect(refined.startSeconds).toBeLessThanOrEqual(1000.5);
  });

  test("one announcement-like sentence at the very start is not enough to move it", () => {
    const refined = refineWithTranscript(audio, sermon({ 1001: "Good morning everyone, welcome to week three of our series." }));
    expect(refined.startSeconds).toBeLessThanOrEqual(1000.5);
  });

  test("a closing cue right at the end without a pause before it is kept", () => {
    const refined = refineWithTranscript(audio, sermon({ 3660: "Before you leave, remember he goes with you." }));
    expect(refined.endSeconds).toBeGreaterThanOrEqual(3699);
  });

  test("a start more than 3 minutes in is not taken from the transcript; the step says to check it", () => {
    const lines: Record<number, string> = {};
    for (let t = 1001; t < 1250; t += 17) lines[t] = "Sign up this week for small groups and next week's potluck.";
    const refined = refineWithTranscript(audio, sermon(lines));
    expect(refined.startSeconds).toBeLessThanOrEqual(1000.5);
    expect(refined.notes?.join(" ")).toContain("Announcements may run until");
  });
});

test("AC:EDIT-3 soft-spoken preaching is not cut as a pause: the pause threshold comes from the sermon, not the band", () => {
  // 10 ms frames: 5 min of band at -8 dB, then a sermon at -20 dB with 0.1 s word gaps at -50 dB, a 2.5 s pause,
  // and a 3 s soft-spoken passage at -38 dB.
  const db: number[] = [];
  const add = (seconds: number, level: number | ((i: number) => number)) => {
    for (let i = 0; i < Math.round(seconds * 100); i++) db.push(typeof level === "number" ? level : level(i));
  };
  const speech = (soft: number) => (i: number) => (i % 30 < 20 ? soft : -50);
  add(300, -8);
  add(20, speech(-20));
  add(2.5, -50); // a real pause at 322 s
  add(10, speech(-20));
  add(3, (i) => (i % 30 < 25 ? -38 : -41)); // soft passage at 334.5 s
  add(20, speech(-20));
  const levels = { db: Float32Array.from(db) };

  const whole = analyzeLevels(levels);
  const soft = (s: { startSeconds: number; endSeconds: number }) => s.startSeconds < 337 && s.endSeconds > 335;
  expect(whole.silences.some(soft)).toBe(true); // the old way: the soft passage reads as silence

  const { silences } = sermonSilences(levels, 300, 355.5);
  expect(silences.some(soft)).toBe(false);
  const plan = planEdit(silences, 300, 355.5);
  expect(plan.pausesShortened).toBe(1);
  expect(plan.removedSeconds).toBeCloseTo(2.5 - 0.7, 1);
});

describe("audio boundaries", () => {
  const region = (kind: "speech" | "music" | "silence", startSeconds: number, endSeconds: number) => ({ kind, startSeconds, endSeconds });
  const analysis = (timeline: ReturnType<typeof region>[]): AudioAnalysis => ({
    durationSeconds: timeline.at(-1)!.endSeconds,
    thresholdDb: -45,
    timeline,
    silences: [],
  });

  test("AC:EDIT-2 a 20 s video illustration does not split the sermon; a worship song still ends it", () => {
    const b = detectSermon(
      analysis([
        region("music", 0, 300), // worship
        region("speech", 300, 400), // announcements
        region("music", 400, 640), // a 4-minute song
        region("speech", 640, 1500), // sermon, first part
        region("music", 1500, 1520), // a video illustration
        region("speech", 1520, 2400), // sermon, second part (longer)
        region("music", 2400, 2700), // closing song
      ]),
    );
    expect(b.startSeconds).toBeCloseTo(639.5, 1);
    expect(b.endSeconds).toBeCloseTo(2400.5, 1);
    expect(b.notes?.[0]).toContain("Joined 2 speech stretches");
  });
});

test("whisper.cpp JSON offsets become seconds of the whole recording", () => {
  const json = { transcription: [{ offsets: { from: 1500, to: 4200 }, text: " Turn with me." }, { offsets: { from: 4200, to: 4300 }, text: " " }] };
  expect(parseWhisperCppJson(json, 600)).toEqual([{ startSeconds: 601.5, endSeconds: 604.2, text: "Turn with me." }]);
});
