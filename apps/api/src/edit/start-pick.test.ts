import { describe, expect, test } from "bun:test";
import type { NewAiUsage } from "@studio/db";
import { metered } from "../ai/metered.ts";
import { AiError, type AiBackend, NO_USAGE } from "../ai/model.ts";
import { hasScriptureCue, pickStart } from "./start-pick.ts";

/**
 * #38: the edit opens where the message begins, past a welcome, announcements and an interview in the preacher's
 * own voice. Timings modelled on a real service ("Take God Seriously"): the speaking starts at 22:02, the message at
 * 34:10. One transcript segment per word, as whisper.cpp writes with -ml 1 -sow.
 */
const words = (from: number, text: string, perWord = 0.3) =>
  text.split(" ").map((w, i) => ({ startSeconds: from + i * perWord, endSeconds: from + (i + 1) * perWord, text: w }));

const detected = { startSeconds: 1321.9, endSeconds: 4457.6 };
const service = [
  ...words(1322.2, "My name is Brian, the church planting pastor here."),
  ...words(1331.7, "A few announcements to put on your radar before we get going."),
  ...words(1336.2, "We have a women's Christmas brunch on Saturday."),
  ...words(1470, "So I have an exciting announcement."),
  ...words(1492.9, "I'm going to invite Chloe and Mason up here."),
  ...words(1806, "Mason, what do you love about leading worship?"),
  ...words(2047.1, "So we love you guys, we're so excited."),
  ...words(2050.2, "All right, grab a copy of God's word, turn to Micah."),
  ...words(2063, "Last week we did one whole verse."),
  ...words(2134, "This morning, the title of the sermon is take God seriously."),
];
// Sentence ids as the model sees them: 0 "My name is Brian…", 7 "All right, grab a copy…".
const MESSAGE = 7;

/** A model that gives `answer` (or throws it), through the metered wrapper as in the job. */
function modelAnswering(answer: unknown) {
  const rows: NewAiUsage[] = [];
  const prompts: string[] = [];
  const backend: AiBackend = {
    name: "fake model",
    async complete({ prompt }) {
      prompts.push(prompt);
      if (answer instanceof Error) throw answer;
      return { output: answer, usage: NO_USAGE };
    },
  };
  return { model: metered(backend, async (r) => void rows.push(r), { sermonId: null }), rows, prompts };
}

describe("AC:EDIT-2 #38 the edit opens where the message begins", () => {
  test("past twelve minutes of announcements and an interview, on the sentence the AI chose; the other starts are one click away", async () => {
    const { model, rows } = modelAnswering({
      startSentence: MESSAGE,
      confidence: "high",
      reason: "After the interview he asks everyone to turn to Micah.",
      alternates: [
        { sentence: 4, label: "Interview with Chloe and Mason" },
        { sentence: 3, label: "End of the announcements" },
      ],
    });
    const picked = await pickStart(service, detected, model);
    // Twelve minutes in: the 3-minute cap on moving the start does not hold this back.
    expect(picked?.startSeconds).toBeCloseTo(2050.2 - 0.3, 2);
    expect(picked?.pick).toMatchObject({ confidence: "high", by: "ai", chosen: { line: "All right, grab a copy of God's word, turn to Micah." } });
    expect(picked?.pick.alternates.map((c) => [c.label, c.startSeconds, c.line])).toEqual([
      ["Where the speaking starts", detected.startSeconds, "My name is Brian, the church planting pastor here."],
      ["Interview with Chloe and Mason", 1492.6, "I'm going to invite Chloe and Mason up here."],
      ["End of the announcements", 1469.7, "So I have an exciting announcement."],
    ]);
    expect(rows.map((r) => [r.feature, r.ok])).toEqual([["sermon_start", true]]);
  });

  test("AC:EDIT-2 never opens mid-sentence: over applause, where whisper gives the first words no time, it opens after the sentence before", async () => {
    // As whisper wrote it on the real service: "All right, grab" squeezed into no time at 2055.46.
    const applause = [
      ...service.filter((w) => w.startSeconds < 2050 || w.startSeconds >= 2063),
      ...["All", "right,", "grab"].map((text) => ({ startSeconds: 2055.46, endSeconds: 2055.46, text })),
      ...words(2055.49, "a copy of God's word, turn to Micah."),
    ];
    const { model } = modelAnswering({ startSentence: MESSAGE, confidence: "high", reason: "Turn to Micah.", alternates: [] });
    const picked = await pickStart(applause, detected, model);
    // Where "excited." ends (2049.5): before the applause and every word of the next sentence.
    expect(picked?.startSeconds).toBeCloseTo(2049.5, 2);
  });

  test("AC:EDIT-2 a service where the message comes straight after the worship keeps its start: nothing extra is cut", async () => {
    const { model } = modelAnswering({ startSentence: 0, confidence: "high", reason: "He opens with the text.", alternates: [{ sentence: MESSAGE, label: "Scripture reading" }] });
    const picked = await pickStart(service, detected, model);
    expect(picked?.startSeconds).toBe(detected.startSeconds);
  });

  test("AC:EDIT-2 when the AI isn't sure, the start doesn't move: its choice is offered first and the preview asks for a check", async () => {
    // On a real service the model, unsure, chose 15 s in and would have cut the preacher's opening lines.
    const { model } = modelAnswering({ startSentence: MESSAGE, confidence: "low", reason: "No clear handoff.", alternates: [] });
    const picked = await pickStart(service, detected, model);
    expect(picked?.startSeconds).toBe(detected.startSeconds);
    expect(picked?.pick).toMatchObject({ confidence: "low", by: "ai" });
    expect(picked?.pick.alternates[0]).toMatchObject({ label: "Message may begin", line: "All right, grab a copy of God's word, turn to Micah." });
  });

  test.each([
    ["AI is off", null],
    ["the AI fails", new AiError("timed out after 600 s")],
    ["the AI names a sentence that doesn't exist", { startSentence: 99, confidence: "high", reason: "x", alternates: [] }],
  ] as const)("AC:EDIT-2 when %s, the start stays where the speaking starts, marked for checking, with the scripture cue offered", async (_, answer) => {
    const picked = await pickStart(service, detected, answer === null ? null : modelAnswering(answer).model);
    expect(picked?.startSeconds).toBe(detected.startSeconds);
    expect(picked?.pick).toMatchObject({ confidence: "low", by: "rules" });
    expect(picked?.pick.alternates[0]).toMatchObject({ label: "Scripture reading", line: "All right, grab a copy of God's word, turn to Micah." });
  });
});

describe("#38 scripture cues: an invitation to open the Bible is a strong hint that the message starts", () => {
  test.each([
    "All right, grab a copy of God's word, turn to Micah.",
    "Alright, grab your Bibles.",
    "Turn with me to Romans chapter 8.",
    "Go ahead and open your Bibles to John 3.",
    "If you have your Bible, turn to Psalm 23.",
    "If you've got a copy of God's word, find your place in Micah.",
    "Take out your Bibles this morning.",
    "Open up to the book of Acts.",
    "Let's read from the book of Micah.",
    "Read along with me.",
    "Our text this morning is Micah 6.",
  ])("cue: %s", (line) => expect(hasScriptureCue(line)).toBe(true));

  test.each([
    "It's good to be with you this morning as we open God's Word together.", // the welcome on the real service
    "Jesus turned to his disciples.",
    "I read a great book this week.",
    "Sign up for the women's brunch in the lobby.",
  ])("not a cue: %s", (line) => expect(hasScriptureCue(line)).toBe(false));

  test("the model is told which sentences carry a cue", async () => {
    const { model, prompts } = modelAnswering({ startSentence: MESSAGE, confidence: "high", reason: "Turn to Micah.", alternates: [] });
    await pickStart(service, detected, model);
    const marked = prompts[0]!.split("\n").filter((l) => l.includes("(scripture cue)"));
    expect(marked).toEqual([expect.stringContaining("All right, grab a copy of God's word, turn to Micah.")]);
  });
});
