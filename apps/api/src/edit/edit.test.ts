import { describe, expect, test } from "bun:test";
import { type AudioAnalysis, analyzeLevels, sermonSilences } from "./analysis.ts";
import { type Boundaries, detectSermon, narrowToVoice, refineWithTranscript, sentencesFromWords, snapToSentences } from "./boundaries.ts";
import { planEdit, readPauses } from "./plan.ts";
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

describe("BUG-edit-ends-and-pauses: pauses on a real sermon (timings modelled on it)", () => {
  // "Go ahead and take a moment and pray.", 44 s of silence with two sips of water in it, then he prays aloud.
  const words = (from: number, text: string) =>
    text.split(" ").map((w, i) => ({ startSeconds: from + i * 0.3, endSeconds: from + (i + 1) * 0.3, text: w }));
  const silences = [
    { startSeconds: 102.4, endSeconds: 107 },
    { startSeconds: 107.1, endSeconds: 122 }, // a sip at 107–107.1
    { startSeconds: 122.3, endSeconds: 144 }, // another at 122–122.3
  ];
  const plan = (lastSentence: string, extra: { startSeconds: number; endSeconds: number; text: string }[] = []) =>
    planEdit(readPauses(silences, [...words(100, lastSentence), ...extra, ...words(144, "Father, forgive us.")]).pauses, 90, 160);
  const slivers = (keeps: { startSeconds: number; endSeconds: number }[]) =>
    keeps.slice(1, -1).filter((k) => k.endSeconds - k.startSeconds < 2);

  test("AC:EDIT-3 the pause he asks for is kept whole: no cut, so he never jumps position while the room prays", () => {
    const p = plan("Go ahead and take a moment and pray.");
    expect(p.keeps).toEqual([{ startSeconds: 0, endSeconds: 70 }]);
    expect(p.pausesKept.map((k) => [k.startSeconds, k.endSeconds, k.heldFor])).toEqual([[102.4, 144, "Go ahead and take a moment and pray."]]);
  });

  test("AC:EDIT-3 a sound with no word in it is not speech: a long pause with sips of water in it is one cut", () => {
    const p = plan("And that is the hope we have.");
    expect(p.keeps).toEqual([
      { startSeconds: 0, endSeconds: 12.75 },
      { startSeconds: 53.65, endSeconds: 70 },
    ]);
  });

  test("AC:EDIT-3 a word between two pauses is kept, and never as a sliver between two jump cuts", () => {
    const p = plan("And that is the hope we have.", [{ startSeconds: 106.95, endSeconds: 107.3, text: "Yes." }]);
    expect(slivers(p.keeps)).toEqual([]);
    expect(p.keeps.some((k) => k.startSeconds <= 16.95 && k.endSeconds >= 17.3)).toBe(true);
    expect(p.pausesShortened).toBe(1);
    // Without a transcript every sound counts as speech, and still no sliver is left.
    expect(slivers(planEdit(readPauses(silences, null).pauses, 90, 160).keeps)).toEqual([]);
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

describe("BUG-raw-service: sentences on a full service's handoffs (word timings modelled on two public 2-hour services)", () => {
  // One transcript segment per word, as whisper.cpp writes with -ml 1 -sow.
  const words = (from: number, text: string, perWord = 0.3) =>
    text.split(" ").map((w, i) => ({ startSeconds: from + i * perWord, endSeconds: from + (i + 1) * perWord, text: w }));

  test("AC:EDIT-2 the sermon starts at its first sentence: past the host's introduction, the applause and the preacher's greeting", () => {
    const transcript = [
      ...words(4271.6, "Why don't you welcome Pastor Sam as you give your offering?"),
      ...words(4274.7, "(audience applauding)"),
      ...words(4276.4, "You did good, you did good."),
      ...words(4280.9, "Good morning, good morning, good morning."),
      ...words(4284.8, "Our online family, good to see you as well by faith."),
      ...words(4287.9, "We see you."),
      ...words(4297.7, "A woman prayed every morning on her front porch, thanking God for his goodness."),
      ...words(4302.9, "Her neighbor found it irritating."),
    ];
    // The voice pass put the start 2 s early, inside the applause.
    const snapped = snapToSentences({ startSeconds: 4275.5, endSeconds: 6627, method: "audio" }, transcript);
    expect(snapped.startSeconds).toBeCloseTo(4297.4, 1);
    expect(snapped.notes?.join(" ")).toContain("Starts after the greeting");
  });

  test("AC:EDIT-2 \"Thank you, be seated\" is skipped; a short first sentence of the sermon is not", () => {
    const transcript = [
      ...words(4394.9, "So church, could you help me honor and welcome Pastor Lee?"),
      ...words(4409.4, "Thank you, be seated."),
      ...words(4412.7, "Some of you weren't alive yet when I first came here."),
    ];
    // whisper stretched "seated." up to the next word, which once put the cut on top of "Some".
    transcript[transcript.findIndex((w) => w.text === "seated.")]!.endSeconds = 4412.7;
    expect(snapToSentences({ startSeconds: 4411, endSeconds: 7266, method: "audio" }, transcript).startSeconds).toBeCloseTo(4412.4, 1);
    // "Turn to Micah seven." is the sermon, not a courtesy.
    const short = [...words(1000, "Thank you."), ...words(1002, "Turn to Micah seven."), ...words(1004, "Who is a God like you?")];
    expect(snapToSentences({ startSeconds: 999.5, endSeconds: 3000, method: "audio" }, short).startSeconds).toBeCloseTo(1001.7, 1);
  });

  test("AC:EDIT-2 the sermon ends after the preacher's last sentence, before the host takes the microphone back", () => {
    const transcript = [
      ...words(6610.6, "Put that in the chat box and somebody will be with you right away."),
      ...words(6620.8, "According to my chocolate calendar, Christmas is tomorrow."),
      ...words(6633.4, "So good. Just hold your seats for a second."),
      ...words(6637.5, "How many of you are just grateful for Pastor Sam?"),
    ];
    // The voice pass ended at 6624, three seconds before the last word.
    const snapped = snapToSentences({ startSeconds: 4297, endSeconds: 6624, method: "audio" }, transcript);
    expect(snapped.endSeconds).toBeCloseTo(6620.8 + 8 * 0.3 + 0.5, 1);
    expect(snapped.endSeconds).toBeLessThan(6633.4);
  });

  describe("BUG-#7: an altar call with the band's pad under it ends at the preacher's last words, before the song", () => {
    // Word timings from the real 2:15:10 service. The pad made the voice print let go of him at 7269, 15 s before
    // "Just come." (hand-marked end 7284.5); he then calls out "Hallelujah" as the band takes over, and whisper
    // marks music only after the first sung line.
    const voiceEnd: Boundaries = { startSeconds: 4412, endSeconds: 7269, method: "audio" };
    const altarCall = [
      ...words(7264.74, "And God's going to do this."),
      ...words(7268.5, "Hallelujah."),
      ...words(7270.6, "Just keep coming, in close. Just keep coming.", 0.5),
      ...words(7275.7, "Young and old, rich and poor, successful in failures. Doesn't matter. Just come.", 0.55),
    ];
    const lastWordEnd = 7275.7 + 13 * 0.55; // "come."
    const handover = [...words(7283.9, "Hallelujah."), ...words(7287, "Hallelujah."), ...words(7290.3, "Hallelujah.")];
    const song = [...words(7292.2, "I have decided to follow Jesus.", 0.8), ...words(7299, "♪")];
    const endWith = (transcript: { startSeconds: number; endSeconds: number; text: string }[]) => snapToSentences(voiceEnd, transcript).endSeconds;
    const whereTheVoiceEnded = 7264.74 + 6 * 0.3 + 0.5; // after "do this.", as before the fix

    test("AC:EDIT-2 carried through his words over the pad, ending before the \"Hallelujah\"s and the song", () => {
      const snapped = snapToSentences(voiceEnd, [...altarCall, ...handover, ...song]);
      expect(snapped.endSeconds).toBeCloseTo(lastWordEnd + 0.5, 1);
      expect(snapped.endSeconds).toBeLessThan(7283.9);
      expect(snapped.notes?.join(" ")).toContain("Just come.");
      // Music straight after his last words is the handover too.
      expect(endWith([...altarCall, ...words(7284, "♪"), ...song])).toBeCloseTo(lastWordEnd + 0.5, 1);
    });

    test.each([
      ["no song or praise calls follow his words (the transcript just ends)", [...altarCall]],
      ["a 4 s pause, then someone else hands over to the band", [...words(7264.74, "And God's going to do this."), ...words(7271, "Let's stand and worship. Hallelujah. Hallelujah."), ...song]],
      ["a closing cue before the song", [...altarCall.slice(0, 7), ...words(7270.6, "Before you go, grab a connect card."), ...words(7272.6, "Hallelujah. Hallelujah."), ...song]],
    ])("AC:EDIT-2 not carried when the words don't reach the song without a break: %s", (_, transcript) => {
      expect(endWith(transcript)).toBeCloseTo(whereTheVoiceEnded, 1);
    });
  });

  test("BUG-edit-ends-and-pauses AC:EDIT-2 no worship at either end: past a sung prayer whisper wrote as words, and before the song", () => {
    // Timings modelled on a real service. Before the sermon the band plays under a sung prayer: the audio hears
    // music, whisper writes plain words. After it, "Let's stand and respond." and the song, which whisper wraps in ♪.
    const music = [
      { startSeconds: 1213, endSeconds: 1283.4 },
      { startSeconds: 1285.1, endSeconds: 1314.1 },
    ];
    const transcript = [
      ...words(1274.6, "As an exalted king who came here with you, born as a baby."),
      ...words(1284.8, "So he loves you in your humility."),
      ...words(1311.5, "We are here to give it to you."),
      ...words(1314.5, "Amen."),
      ...words(1321.5, "Good morning."),
      ...words(1322.5, "My name is Brian."),
      ...words(1324.8, "I am the church planting pastor here."),
      ...words(4450.5, "We never lose our wonder at your grace."),
      ...words(4453.1, "Amen."),
      ...words(4454.4, "Let's stand and respond."),
      ...words(4473, "♪ When you dwell ♪"),
      ...words(4476.5, "♪ Here without you dwell ♪"),
      ...words(4491.8, "♪ I've seen them you dwell ♪"),
      ...words(4497, "♪ Here without you dwell ♪"),
    ];
    // The audio pass started inside the sung prayer and the voice print followed the singer into the song.
    const snapped = snapToSentences({ startSeconds: 1278.6, endSeconds: 4499, method: "audio" }, transcript, { music });
    expect(snapped.startSeconds).toBeCloseTo(1322.2, 1); // "My name is Brian.", past the greeting
    expect(snapped.endSeconds).toBeCloseTo(4454.4 + 4 * 0.3 + 0.5, 1); // after "respond."
  });

  test("non-speech tokens and whisper's stretched last word do not make sentences", () => {
    const s = sentencesFromWords([
      { startSeconds: 0, endSeconds: 0.4, text: "(audience" },
      { startSeconds: 0.4, endSeconds: 1, text: "applauding)" },
      { startSeconds: 1, endSeconds: 1.2, text: "♪" },
      { startSeconds: 2, endSeconds: 2.3, text: "Christmas" },
      { startSeconds: 2.3, endSeconds: 2.6, text: "is" },
      { startSeconds: 2.6, endSeconds: 9.8, text: "tomorrow." }, // stretched to the next word
      { startSeconds: 9.8, endSeconds: 10.1, text: "So" },
      { startSeconds: 10.1, endSeconds: 10.4, text: "good." },
    ]);
    expect(s.map((x) => x.text)).toEqual(["Christmas is tomorrow.", "So good."]);
    expect(s[0]!.endSeconds).toBeCloseTo(3.8, 5);
  });

  test("a voice span too short to be a sermon leaves the audio block as it was", () => {
    const audio: Boundaries = { startSeconds: 3650, endSeconds: 7420, method: "audio" };
    expect(narrowToVoice(audio, { startSeconds: 5000, endSeconds: 5200 })).toMatchObject({ startSeconds: 3650, endSeconds: 7420 });
    expect(narrowToVoice(audio, { startSeconds: 4296, endSeconds: 6624 })).toMatchObject({ startSeconds: 4296, endSeconds: 6624 });
  });
});
