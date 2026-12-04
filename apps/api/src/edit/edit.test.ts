import { describe, expect, test } from "bun:test";
import { type Boundaries, refineWithTranscript } from "./boundaries.ts";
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

test("whisper.cpp JSON offsets become seconds of the whole recording", () => {
  const json = { transcription: [{ offsets: { from: 1500, to: 4200 }, text: " Turn with me." }, { offsets: { from: 4200, to: 4300 }, text: " " }] };
  expect(parseWhisperCppJson(json, 600)).toEqual([{ startSeconds: 601.5, endSeconds: 604.2, text: "Turn with me." }]);
});
