import { describe, expect, test } from "bun:test";
import { captionConcatList, captionLines } from "./captions.ts";
import { bestWindow, chooseFraming, motionColumns } from "./framing.ts";
import { pickClips, snapToSentences, toSentences, type Word } from "./pick.ts";

/** Words at 2.5 a second from sentences; `gap` seconds of silence after each sentence. */
function speak(sentences: string[], gap = 0.6, from = 0): Word[] {
  const out: Word[] = [];
  let t = from;
  for (const s of sentences) {
    for (const w of s.split(" ")) {
      out.push({ startSeconds: t, endSeconds: t + 0.3, text: w });
      t += 0.4;
    }
    t += gap;
  }
  return out;
}

const filler = (n: number) =>
  Array.from({ length: n }, (_, i) => (i % 2 ? `and then we kept going with point number ${i} here.` : `We looked at point number ${i} of the passage today.`));

describe("clip picking", () => {
  test("AC:CLIPS-7 picks 3–5 non-overlapping clips of 30 s to 3:00 that start and end on sentence edges", () => {
    const words = speak([
      ...filler(6),
      "What does God want from you?",
      "He has told you what is good, to act justly and love mercy.",
      ...filler(20),
      "You were never meant to carry this alone.",
      ...filler(20),
    ]);
    const clips = pickClips(words);
    expect(clips.length).toBeGreaterThanOrEqual(3);
    expect(clips.length).toBeLessThanOrEqual(5);
    for (const c of clips) {
      expect(c.endSeconds - c.startSeconds).toBeGreaterThanOrEqual(30);
      expect(c.endSeconds - c.startSeconds).toBeLessThanOrEqual(180);
      expect(c.words.at(-1)!.text).toMatch(/[.!?]$/);
    }
    for (let i = 1; i < clips.length; i++) expect(clips[i]!.startSeconds).toBeGreaterThanOrEqual(clips[i - 1]!.endSeconds);
    // The question is a strong opening line, so a clip starts on it.
    const q = clips.find((c) => c.openingLine.startsWith("What does God want"));
    expect(q?.reasons).toContain("Opens with a question");
    // No clip opens on a word that leans on what came before.
    for (const c of clips) expect(c.openingLine).not.toMatch(/^and /i);
  });

  test("BUG-#41 never ends or starts a clip mid-sentence, even where whisper broke a sentence at a breath", () => {
    // Every sentence has a 1 s breath in the middle, so the transcript has a "sentence" ending "…the church I love".
    const words: Word[] = [];
    let t = 0;
    for (let i = 0; i < 60; i++) {
      for (const [text, gap] of [[`Point ${i} is that the church I love`, 1.1], ["is not my savior at all.", 0.6]] as const) {
        for (const w of text.split(" ")) {
          words.push({ startSeconds: t, endSeconds: t + 0.3, text: w });
          t += 0.4;
        }
        t += gap - 0.1;
      }
    }
    const sentences = toSentences(words);
    const clips = pickClips(words);
    expect(clips.length).toBeGreaterThanOrEqual(3);
    for (const c of clips) {
      expect(c.words[0]!.text).toBe("Point");
      expect(c.words.at(-1)!.text).toBe("all.");
    }
    // A judge's or pastor's pick on a fragment moves to the full stop; past 3:00 it gives back the setup first.
    expect(snapToSentences(sentences, 3, 12, { minSeconds: 30, maxSeconds: 180 })).toEqual({ i: 2, j: 13 });
    expect(snapToSentences(sentences, 1, 50, { minSeconds: 30, maxSeconds: 180 })).toEqual({ i: 2, j: 51 });
    expect(snapToSentences(sentences, 0, 4, { minSeconds: 30, maxSeconds: 180 })).toBeNull();
  });

  test("never picks a moment whose captions would show a misheard swear word", () => {
    // whisper heard "Micah the Moreshite" as "the more shite" in a real sermon (Nov 29).
    const strong = ["What does God want from you?", "He has told you what is good, to act justly and love mercy."];
    const words = speak([...filler(4), ...strong, "The word of the Lord came to Micah, the more shite,", ...filler(14), ...strong, ...filler(14)]);
    const clips = pickClips(words);
    expect(clips.length).toBeGreaterThan(0);
    for (const c of clips) expect(c.words.map((w) => w.text.toLowerCase()).join(" ")).not.toContain("shite");
  });

  test("stays inside the sermon (not the opening or closing clip) and returns none when speech is too short", () => {
    const words = speak(filler(40), 0.6, 10);
    for (const c of pickClips(words, { withinStartSeconds: 20, withinEndSeconds: 100 })) {
      expect(c.startSeconds).toBeGreaterThanOrEqual(20);
      expect(c.endSeconds).toBeLessThanOrEqual(100);
    }
    expect(pickClips(speak(filler(3)))).toEqual([]);
  });

  test("still finds 3 clips when the transcript lost its punctuation and the pastor talks fast", () => {
    // 3 minutes of unpunctuated speech, 3 words a second, and only short breaths (0.5 s) between thoughts.
    const words: Word[] = [];
    let t = 0;
    for (let i = 0; t < 180; i++) {
      words.push({ startSeconds: t, endSeconds: t + 0.25, text: `word${i}` });
      t += i % 12 === 11 ? 0.75 : 0.33;
    }
    const clips = pickClips(words);
    expect(clips.length).toBeGreaterThanOrEqual(3);
    for (const c of clips) {
      expect(c.endSeconds - c.startSeconds).toBeGreaterThanOrEqual(30);
      expect(c.endSeconds - c.startSeconds).toBeLessThanOrEqual(180);
    }
  });
});

describe("captions", () => {
  test("groups words into short timed lines, in capitals, timed from the clip start", () => {
    const words = speak(["You were never meant to carry this alone.", "God is near."], 0.6, 100);
    // The clip ends 0.35 s after "alone." and just before "God": "God" must not become a caption.
    expect(captionLines(words, 99.85, words[8]!.startSeconds - 0.05).map((l) => l.text).join(" ")).not.toContain("GOD");
    const lines = captionLines(words, 99.85, 106);
    expect(lines[0]).toMatchObject({ startSeconds: 0.15, text: "YOU WERE NEVER MEANT" });
    expect(lines.map((l) => l.text)).toContain("GOD IS NEAR.");
    for (const l of lines) expect(l.text.length).toBeLessThanOrEqual(24);
    for (let i = 1; i < lines.length; i++) expect(lines[i]!.startSeconds).toBeGreaterThanOrEqual(lines[i - 1]!.endSeconds);
  });

  test("the concat list covers the whole clip, blank between captions", () => {
    const list = captionConcatList([{ startSeconds: 1, endSeconds: 2, text: "A" }], ["a.png"], "blank.png", 5);
    expect(list).toBe("ffconcat version 1.0\nfile 'blank.png'\nduration 1.000\nfile 'a.png'\nduration 1.000\nfile 'blank.png'\nduration 3.000\nfile 'blank.png'\n");
  });
});

describe("framing", () => {
  const W = 64;
  const H = 36;
  /** A static scene with a bright block (the preacher) moving around column `at`, and a cut in the middle. */
  function frames(at: number): Uint8Array[] {
    return Array.from({ length: 20 }, (_, f) => {
      const img = new Uint8Array(W * H).fill(f === 10 ? 200 : 40); // frame 10: a cut to a bright slide
      const x0 = at + (f % 4) - 2;
      for (let y = 10; y < 30; y++) for (let x = x0; x < x0 + 4; x++) img[y * W + x] = 230;
      return img;
    });
  }

  test("the steady crop centres on where the motion is, ignoring a cut", () => {
    // 20.3: a 9:16 window rarely spans a whole number of analysis columns.
    const left = bestWindow(motionColumns(frames(16), W, H), 20.3)!;
    expect(left + 10).toBeGreaterThan(13);
    expect(left + 10).toBeLessThan(20);
    const right = bestWindow(motionColumns(frames(52), W, H), 20)!;
    expect(right + 10).toBeGreaterThan(50); // near the right edge, never past it
    expect(right).toBeLessThanOrEqual(W - 20);
  });

  /** Motion per column: a block of `energy` over columns [from, to). */
  const motion = (blocks: [from: number, to: number, energy: number][]) => {
    const cols = new Float64Array(W);
    for (const [from, to, e] of blocks) for (let x = from; x < to; x++) cols[x]! += e;
    return cols;
  };

  test("a pastor who walks the stage gets the whole frame (fit), not a crop they walk out of", () => {
    // Walks from column 8 to column 56 over the clip: motion spread across 48 of 64 columns, crop is 20.
    expect(chooseFraming(motion([[8, 56, 10]]), 20)).toEqual({ framing: "fit" });
    // Standing near the middle: a crop.
    expect(chooseFraming(motion([[28, 36, 10]]), 20)).toMatchObject({ framing: "crop" });
  });

  test("a side screen showing the pastor live (IMAG) never takes the crop while the pastor moves too", () => {
    // The pastor at the centre; the screen at the right edge moves more (it is bigger on camera).
    expect(chooseFraming(motion([[30, 34, 10], [56, 64, 7]]), 20)).toEqual({ framing: "fit" });
    // A small flicker at the edge does not move a crop off the pastor.
    const centre = chooseFraming(motion([[29, 35, 10], [60, 64, 3]]), 20) as { framing: "crop"; left: number };
    expect(centre.framing).toBe("crop");
    expect(centre.left + 10).toBeGreaterThan(28);
    expect(centre.left + 10).toBeLessThan(36);
  });

  test("no motion → no opinion (the caller centres the crop)", () => {
    const still = Array.from({ length: 6 }, () => new Uint8Array(W * H).fill(50));
    expect(bestWindow(motionColumns(still, W, H), 20)).toBeNull();
  });
});
