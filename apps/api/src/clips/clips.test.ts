import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CAPTION_STRIP } from "@studio/shared";
import { reelArgs, run } from "../media/ffmpeg.ts";
import { blankStripPng, captionConcatList, captionFont, captionLines, captionStates, renderCaptionPng } from "./captions.ts";
import { ALIGN_EDGE_SECONDS, retimeClips, transferTimings } from "./retime.ts";
import { localAligner } from "./aligner.ts";
import { windowBounds } from "./pick.ts";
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

/** The caption aligner, when `aligner:setup` was run on this computer (its test is skipped otherwise). */
const installedAligner = await localAligner();

/** Synthetic speech (macOS `say`, one word at a time) laid down at known start times with silence between. */
async function saySpeech(texts: string[], dir: string): Promise<{ wav: string; starts: number[] }> {
  const starts: number[] = [];
  const parts: string[] = [];
  let t = 0.5;
  for (const [i, w] of texts.entries()) {
    const aiff = join(dir, `${i}.aiff`);
    await Bun.spawn(["say", "-o", aiff, w]).exited;
    const wav = join(dir, `${i}.wav`);
    await run("ffmpeg", ["-y", "-i", aiff, "-af", "silenceremove=start_periods=1:start_threshold=-45dB,areverse,silenceremove=start_periods=1:start_threshold=-45dB,areverse", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", wav]);
    starts.push(t);
    parts.push(`[${i}:a]adelay=${Math.round(t * 1000)}:all=1[d${i}]`);
    t += 0.25 + (await Bun.file(wav).arrayBuffer()).byteLength / 32000;
  }
  const wav = join(dir, "speech.wav");
  await run("ffmpeg", ["-y", ...texts.flatMap((_, i) => ["-i", join(dir, `${i}.wav`)]), "-filter_complex", `${parts.join(";")};${texts.map((_, i) => `[d${i}]`).join("")}amix=inputs=${texts.length}:normalize=0`, "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", wav]);
  return { wav, starts };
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
  test("groups words into short timed lines in the case they were spoken, timed from the clip start", () => {
    const words = speak(["You were never meant to carry this alone.", "God is near."], 0.6, 100);
    // The clip ends 0.35 s after "alone." and just before "God": "God" must not become a caption.
    expect(captionLines(words, 99.85, words[8]!.startSeconds - 0.05).map((l) => l.text).join(" ")).not.toContain("God");
    const lines = captionLines(words, 99.85, 106);
    expect(lines[0]).toMatchObject({ startSeconds: 0.15, text: "You were never meant" });
    expect(lines.map((l) => l.text)).toContain("God is near.");
    for (const l of lines) expect(l.text.length).toBeLessThanOrEqual(24);
    for (let i = 1; i < lines.length; i++) expect(lines[i]!.startSeconds).toBeGreaterThanOrEqual(lines[i - 1]!.endSeconds);
  });

  test("the concat list covers the whole clip, blank between captions", () => {
    const list = captionConcatList([{ startSeconds: 1, endSeconds: 2, text: "A" }], ["a.png"], "blank.png", 5);
    expect(list).toBe("ffconcat version 1.0\nfile 'blank.png'\nduration 1.000\nfile 'a.png'\nduration 1.000\nfile 'blank.png'\nduration 3.000\nfile 'blank.png'\n");
  });
});

describe("caption timing (BUG-#43)", () => {
  test("BUG-#43: each caption word appears on screen when it is spoken, not when its line starts", async () => {
    // One line, four words spoken 0.5–0.7 s apart, in a clip cut 10 s into a synthetic master.
    const spoken = [11.0, 11.5, 12.2, 12.6];
    const words: Word[] = ["God", "is", "near", "today."].map((text, i) => ({ text, startSeconds: spoken[i]!, endSeconds: spoken[i]! + 0.35 }));
    const lines = captionLines(words, 10, 14);
    expect(lines.map((l) => l.text)).toEqual(["God is near today."]);
    const dir = await mkdtemp(join(tmpdir(), "studio-captions-"));
    try {
      const master = join(dir, "master.mp4");
      await run("ffmpeg", ["-y", "-f", "lavfi", "-i", "color=c=gray:s=1920x1080:r=30:d=15", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-t", "15", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", master]);
      const font = await captionFont();
      const states = captionStates(lines);
      const files = await Promise.all(states.map(async (st, i) => { const f = join(dir, `cap-${i}.png`); await Bun.write(f, renderCaptionPng(st.text, font, st.shown)); return f; }));
      await Bun.write(join(dir, "blank.png"), blankStripPng());
      await Bun.write(join(dir, "list.ffconcat"), captionConcatList(states, files, join(dir, "blank.png"), 4));
      const reel = join(dir, "reel.mp4");
      await run("ffmpeg", reelArgs({ input: master, output: reel, startSeconds: 10, endSeconds: 14, frame: { framing: "fit" }, captions: { list: join(dir, "list.ffconcat"), top: CAPTION_STRIP.top } }));
      // How much white caption text each frame of the rendered reel shows in the caption strip.
      const { stderr } = await run("ffmpeg", ["-i", reel, "-vf", `crop=1080:${CAPTION_STRIP.height}:0:${CAPTION_STRIP.top},format=gray,lut=y='if(gt(val,245),255,0)',signalstats,metadata=print:key=lavfi.signalstats.YAVG`, "-f", "null", "-"]);
      const ink = [...stderr.matchAll(/pts_time:([\d.]+)[\s\S]*?YAVG=([\d.]+)/g)].map((m) => ({ t: Number(m[1]), white: Number(m[2]) }));
      // Each time more text appears, in order: one step per word, each within a frame (1/30 s) after it is spoken.
      const grows = ink.filter((f, i) => i > 0 && f.white > ink[i - 1]!.white + 0.3).map((f) => f.t);
      expect(grows).toHaveLength(4);
      grows.forEach((t, i) => {
        expect(t).toBeGreaterThanOrEqual(spoken[i]! - 10 - 0.001);
        expect(t).toBeLessThanOrEqual(spoken[i]! - 10 + 1 / 30 + 0.001);
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 60_000);

  test("BUG-#43: a clip's words take the timings heard in the clip's own audio, keeping the transcript's text", () => {
    // The sermon-long transcript drifted 0.6 s late over this stretch; the clip heard on its own has it right,
    // misheard one word ("naval", corrected to "navel" in the transcript) and missed another ("the").
    const long = speak(["Look at the navel of the world today."], 0.6, 100).map((w, i) => (i >= 2 ? { ...w, startSeconds: w.startSeconds + 0.6, endSeconds: w.endSeconds + 0.6 } : w));
    const truth = speak(["Look at the navel of the world today."], 0.6, 100);
    const heard = truth.map((w) => (w.text === "navel" ? { ...w, text: "naval" } : w)).filter((w) => w.text !== "the");
    const out = transferTimings(long, heard, { startSeconds: 99, endSeconds: 105 });
    expect(out.map((w) => w.text)).toEqual(long.map((w) => w.text));
    // Every word it heard is at the heard time; the two it did not are placed between their neighbours.
    out.forEach((w, i) => {
      if (w.text !== "navel" && w.text !== "the") expect(w.startSeconds).toBeCloseTo(truth[i]!.startSeconds, 3);
    });
    for (let i = 1; i < out.length; i++) expect(out[i]!.startSeconds).toBeGreaterThanOrEqual(out[i - 1]!.endSeconds);
  });
});

describe("caption re-timing keeps every clip whole (BUG-#43)", () => {
  // The sermon-long transcript has every word 0.6 s late; the clip heard on its own has them right.
  const sentences = ["Before this one.", "First words of the clip here.", "Last words end it now.", "After the clip."];
  const long = speak(sentences, 0.6, 20).map((w) => ({ ...w, startSeconds: w.startSeconds + 0.6, endSeconds: w.endSeconds + 0.6 }));
  const truth = speak(sentences, 0.6, 20);
  const picked = windowBounds(toSentences(long), 1, 2);
  const withMaster = async (fn: (master: string, dir: string) => Promise<void>) => {
    const dir = await mkdtemp(join(tmpdir(), "studio-retime-"));
    try {
      const master = join(dir, "master.wav");
      await run("ffmpeg", ["-y", "-f", "lavfi", "-i", "sine=f=220:r=16000:d=120", master]);
      await fn(master, dir);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };

  test("BUG-#43: re-heard words 0.6 s earlier move the cut points, so the clip keeps its first and last word", async () => {
    // Kept as picked, the window would now cut "First" off: the sermon-long times put it 0.6 s later than it is said.
    expect(captionLines(truth, picked.startSeconds, picked.endSeconds)[0]!.text).not.toMatch(/^First/);
    await withMaster(async (master, dir) => {
      const range = Math.max(0, picked.startSeconds - 10);
      const listener = { name: "test", transcribe: async () => truth.map((w) => ({ ...w, startSeconds: w.startSeconds - range, endSeconds: w.endSeconds - range })) };
      const out = await retimeClips(long, [picked], { master, transcriber: listener, masterSeconds: 120, workDir: dir, bounds: { lo: 0, hi: 60 } });
      const [win] = out.windows;
      const lines = captionLines(out.words, win!.startSeconds, win!.endSeconds);
      expect(lines.map((l) => l.text).join(" ")).toBe("First words of the clip here. Last words end it now.");
      expect(lines[0]!.words![0]).toBeCloseTo(truth[3]!.startSeconds - win!.startSeconds, 3);
      // Padded inside the pauses around it, never into "one." before or "After" behind.
      expect(win!.startSeconds).toBeGreaterThan(truth[2]!.endSeconds);
      expect(win!.endSeconds).toBeLessThan(truth[14]!.startSeconds);
    });
  });

  test("BUG-#43: the aligner's times win; if it fails, whisper's are used and the failure is told", async () => {
    await withMaster(async (master, dir) => {
      const range = Math.max(0, picked.startSeconds - 10);
      // The aligner puts every word 0.6 s earlier than the transcript, in the clip's own time; whisper hears them 0.3 s early.
      const aligner = { name: "test aligner", align: async (_wav: string, texts: string[]) => texts.map((_, i) => ({ startSeconds: long.find((w) => w.text.trim() === texts[i])!.startSeconds - 0.6 - range, endSeconds: long.find((w) => w.text.trim() === texts[i])!.endSeconds - 0.6 - range })) };
      const listener = { name: "test", transcribe: async () => long.map((w) => ({ ...w, startSeconds: w.startSeconds - 0.3 - range, endSeconds: w.endSeconds - 0.3 - range })) };
      const bounds = { lo: 0, hi: 60 };
      const aligned = await retimeClips(long, [picked], { master, aligner, transcriber: listener, masterSeconds: 120, workDir: dir, bounds });
      expect(aligned.methods).toEqual(["aligner"]);
      expect(aligned.words.find((w) => w.text === "First")!.startSeconds).toBeCloseTo(truth.find((w) => w.text === "First")!.startSeconds, 3);
      const errors: string[] = [];
      const broken = { name: "test aligner", align: async () => { throw new Error("aligner exited 1"); } };
      const fallback = await retimeClips(long, [picked], { master, aligner: broken, transcriber: listener, masterSeconds: 120, workDir: dir, bounds, onError: (_e, m) => errors.push(m) });
      expect(errors).toEqual(["aligner"]);
      expect(fallback.methods).toEqual(["whisper"]);
      expect(fallback.words.find((w) => w.text === "First")!.startSeconds).toBeCloseTo(long.find((w) => w.text === "First")!.startSeconds - 0.3, 3);
    });
  });

  test("BUG-#47: each aligned time goes to the word it was found for, even when that word is also said just before the aligned stretch", async () => {
    // "the" is said twice, 0.8 s apart, across the edge of the audio the aligner is asked about: the first is left
    // out (too near the cut), the second is the first word it places. Its time must not go to the first "the".
    const texts = "we saw that day how the road runs the the hill is quiet again and he goes away from it all".split(" ");
    const words: Word[] = texts.map((text, i) => ({ text, startSeconds: 20 + 0.4 * i, endSeconds: 20.3 + 0.4 * i }));
    const clip = { startSeconds: 31.5, endSeconds: 52 };
    await withMaster(async (master, dir) => {
      const range = clip.startSeconds - 10; // 21.5: the aligned words start ALIGN_EDGE_SECONDS later, at 23.5
      const inside = words.filter((w) => w.startSeconds >= range + ALIGN_EDGE_SECONDS && w.endSeconds <= clip.endSeconds + 10 - ALIGN_EDGE_SECONDS);
      expect([inside[0]!.text, words[words.indexOf(inside[0]!) - 1]!.text]).toEqual(["the", "the"]);
      // The aligner hears every word 0.25 s earlier than the transcript says.
      const early = { name: "test aligner", align: async (_wav: string, asked: string[]) => {
        expect(asked).toEqual(inside.map((w) => w.text));
        return inside.map((w) => ({ startSeconds: w.startSeconds - 0.25 - range, endSeconds: w.endSeconds - 0.25 - range }));
      } };
      const out = await retimeClips(words, [clip], { master, aligner: early, masterSeconds: 120, workDir: dir, bounds: { lo: 0, hi: 120 } });
      expect(out.methods).toEqual(["aligner"]);
      for (const [i, w] of words.entries()) {
        const moved = inside.includes(w);
        expect({ i, start: out.words[i]!.startSeconds }).toEqual({ i, start: +(w.startSeconds - (moved ? 0.25 : 0)).toFixed(3) });
      }
    });
  });

  test("BUG-#43: a re-padded window that would break the 30 s to 3:00 rule keeps the window it was picked with", async () => {
    // A clip just over 30 s whose speech the aligner finds 5% faster: re-padded, it would be under 30 s.
    const words = speak(Array.from({ length: 40 }, () => "and so it goes."), 0.35, 20);
    const ss = toSentences(words);
    const j = ss.findIndex((x) => x.endSeconds - ss[1]!.startSeconds >= 30);
    const win = windowBounds(ss, 1, j);
    expect(win.endSeconds - win.startSeconds).toBeGreaterThanOrEqual(30);
    expect(win.endSeconds - win.startSeconds).toBeLessThan(32);
    await withMaster(async (master, dir) => {
      const range = Math.max(0, win.startSeconds - 10);
      const at = (t: number) => ss[1]!.startSeconds + (t - ss[1]!.startSeconds) * 0.95 - range;
      const squeeze = { name: "test aligner", align: async (_wav: string, texts: string[]) => {
        const inside = words.filter((w) => w.startSeconds >= range + ALIGN_EDGE_SECONDS && w.endSeconds <= win.endSeconds + 10 - ALIGN_EDGE_SECONDS);
        expect(inside).toHaveLength(texts.length);
        return inside.map((w) => ({ startSeconds: at(w.startSeconds), endSeconds: at(w.endSeconds) }));
      } };
      const out = await retimeClips(words, [win], { master, aligner: squeeze, masterSeconds: 120, workDir: dir, bounds: { lo: 0, hi: 60 } });
      expect(out.methods).toEqual(["aligner"]);
      expect(out.windows).toEqual([win]);
    });
  });

  test.skipIf(process.platform !== "darwin" || !installedAligner)("BUG-#43: the installed aligner puts every word within 0.2 s of where it starts, most within 20 ms (synthetic speech)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "studio-aligner-"));
    try {
      const texts = ["Grace", "and", "peace", "to", "you", "today"];
      const { wav, starts } = await saySpeech(texts, dir);
      const found = await installedAligner!.align(wav, texts);
      const errors = found.map((w, i) => Math.abs(w!.startSeconds - starts[i]!)).sort((a, b) => a - b);
      for (const e of errors) expect(e).toBeLessThanOrEqual(0.2);
      expect(errors[Math.floor(errors.length / 2)]!).toBeLessThanOrEqual(0.02);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 60_000);

  test.skipIf(process.platform !== "darwin" || !installedAligner)("BUG-#47: speech the transcript left out (a lead-in, a repeated word, a filler) doesn't pull the words around it off time", async () => {
    // Whisper writes what the pastor meant: it drops a stutter ("the, the"), a filler, and the clip's audio can start
    // before its first listed word. Each listed word must still show within 0.2 s of when it is first said.
    const dir = await mkdtemp(join(tmpdir(), "studio-aligner-"));
    try {
      const spoken = ["this", "evening", "things", "are", "the", "the", "road", "turns", "well", "north", "today"];
      const listed = [2, 3, 4, 6, 7, 9, 10]; // "things are the road turns north today": not the lead-in, the second "the", "well"
      const { wav, starts } = await saySpeech(spoken, dir);
      const found = await installedAligner!.align(wav, listed.map((i) => spoken[i]!));
      for (const [k, i] of listed.entries()) expect({ word: spoken[i], off: Math.abs(found[k]!.startSeconds - starts[i]!) <= 0.2 }).toEqual({ word: spoken[i], off: true });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 60_000);

  test("BUG-#43: a clip that cannot be heard again keeps the sermon-long times and is still made", async () => {
    await withMaster(async (master, dir) => {
      const errors: unknown[] = [];
      const deaf = { name: "test", transcribe: async () => { throw new Error("whisper-cli exited 1"); } };
      const out = await retimeClips(long, [picked], { master, transcriber: deaf, masterSeconds: 120, workDir: dir, bounds: { lo: 0, hi: 60 }, onError: (e) => errors.push(e) });
      expect(out.methods).toEqual(["sermon-long"]);
      expect(errors).toHaveLength(1);
      expect(out.words).toEqual(long);
      expect(out.windows).toEqual([picked]);
    });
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
