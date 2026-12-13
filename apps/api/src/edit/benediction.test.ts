import { describe, expect, test } from "bun:test";
import { metered } from "../ai/metered.ts";
import { AiError, type AiBackend, NO_USAGE } from "../ai/model.ts";
import { BENEDICTION_SYSTEM, findBenediction, settleClosing } from "./benediction.ts";
import { appendClosing, planEdit } from "./plan.ts";

/**
 * A communion Sunday: the sermon ends at 42:00, communion and a song run for seven minutes, then the pastor closes
 * with a benediction at 49:29 and a sign-off. Synthetic lines; one transcript segment per word, as whisper.cpp
 * writes with -ml 1 -sow.
 */
const words = (from: number, text: string, perWord = 0.3) =>
  text.split(" ").map((w, i) => ({ startSeconds: from + i * perWord, endSeconds: from + (i + 1) * perWord, text: w }));

const sermon = { startSeconds: 114.9, endSeconds: 2520.8 };
const afterSermon = [
  ...words(2525, "When you're ready, come forward and grab the elements."),
  ...words(2745, "Father, thank you for the cross, in Jesus' name, amen."),
  ...words(2781, "Grab the bread."),
  ...words(2790, "This is my body, which is for you."),
  ...words(2830, "Let's respond and worship together."),
  ...words(2969, "Your benediction today comes from Numbers chapter six."),
  ...words(2972, "The Lord bless you and keep you, the Lord make his face shine on you and give you peace, amen."),
  ...words(2995, "Have a great week."),
];
// Sentence ids as the model sees them: 5 introduces the benediction, 6 is the blessing, 7 the sign-off.
const [INTRO, BLESSING] = [5, 6];

function modelAnswering(answer: unknown) {
  const prompts: string[] = [];
  const backend: AiBackend = {
    name: "fake model",
    async complete({ prompt }) {
      prompts.push(prompt);
      if (answer instanceof Error) throw answer;
      return { output: answer, usage: NO_USAGE };
    },
  };
  return { model: metered(backend, async () => {}, { sermonId: null }), prompts };
}

/** The final plan as the job builds it: the sermon's, then the benediction's appended. */
function finalPlan(closing: { startSeconds: number; endSeconds: number } | null, end = sermon.endSeconds) {
  const plan = planEdit([], sermon.startSeconds, end);
  return closing ? appendClosing(plan, planEdit([], closing.startSeconds, closing.endSeconds)) : plan;
}

describe("AC:EDIT-BENEDICTION the edit always ends on the benediction", () => {
  test("sermon end, then communion and a song left out, then the benediction kept as the last segment", async () => {
    const { model, prompts } = modelAnswering({ found: true, firstSentence: INTRO, lastSentence: BLESSING, reason: "He closes with a blessing from Numbers 6." });
    const found = await findBenediction(afterSermon, sermon, model);
    expect(prompts[0]).toContain("[6] 7:31 (blessing cue) The Lord bless you and keep you");
    expect(found.closing).toMatchObject({ by: "ai", line: expect.stringContaining("Your benediction today") });
    // From the line that introduces it to just after its "amen", not into "Have a great week."
    expect(found.closing!.startSeconds).toBeCloseTo(2969 - 0.3, 2);
    expect(found.closing!.endSeconds).toBeLessThan(2995);

    const settled = settleClosing(sermon, found.closing);
    expect(settled.endSeconds).toBe(sermon.endSeconds);
    const plan = finalPlan(settled.closing);
    expect(plan.endSeconds).toBe(found.closing!.endSeconds);
    // Keeps are relative to the sermon's start: the sermon, then the benediction, and nothing of the seven minutes between.
    expect(plan.keeps).toEqual([
      { startSeconds: 0, endSeconds: expect.closeTo(sermon.endSeconds - sermon.startSeconds, 2) },
      { startSeconds: expect.closeTo(found.closing!.startSeconds - sermon.startSeconds, 2), endSeconds: expect.closeTo(found.closing!.endSeconds - sermon.startSeconds, 2) },
    ]);
  });

  test("without a model, or when it fails, the blessing formula still keeps the benediction", async () => {
    for (const model of [null, modelAnswering(new AiError("Claude is not signed in")).model]) {
      const found = await findBenediction(afterSermon, sermon, model);
      expect(found.closing).toMatchObject({ by: "rules", startSeconds: expect.closeTo(2969 - 0.3, 2) });
      expect(found.closing!.endSeconds).toBeLessThan(2995);
    }
  });

  test("a service with no benediction ends on the sermon, exactly as before", async () => {
    const noBlessing = afterSermon.filter((w) => w.startSeconds < 2969 || w.startSeconds >= 2995);
    for (const model of [null, modelAnswering({ found: false, firstSentence: null, lastSentence: null, reason: "No blessing at the end." }).model]) {
      const found = await findBenediction(noBlessing, sermon, model);
      expect(found.closing).toBeNull();
      const settled = settleClosing(sermon, found.closing);
      expect(settled).toEqual({ endSeconds: sermon.endSeconds, closing: null });
      expect(finalPlan(settled.closing)).toEqual(planEdit([], sermon.startSeconds, sermon.endSeconds));
    }
  });

  test("the model's 'none' is trusted, and the word rule never takes a song, an announcement or a communion line", async () => {
    const beforeBlessing = afterSermon.filter((w) => w.startSeconds < 2969);
    const none = { found: false, firstSentence: null, lastSentence: null, reason: "No spoken benediction." };
    const services = {
      // The band sings "The Blessing": the formula, sung, with no spoken benediction.
      song: [...beforeBlessing, ...words(2969, "The Lord bless you and keep you, make his face shine upon you and be gracious to you.")],
      announcement: [...beforeBlessing, ...words(2969, "Next week we will have a longer benediction and a baptism.")],
      communion: [...beforeBlessing, ...words(2969, "As you take the cup, receive this blessing of his grace.")],
    };
    for (const [name, service] of Object.entries(services)) {
      expect({ name, closing: (await findBenediction(service, sermon, modelAnswering(none).model)).closing }).toEqual({ name, closing: null });
    }
    // With no model only a blessing formula counts: the word "benediction" or "receive this blessing" alone is none.
    for (const service of [services.announcement, services.communion]) expect((await findBenediction(service, sermon, null)).closing).toBeNull();
  });

  test("a benediction already in the sermon's last words is not kept twice or cut around", () => {
    const blessing = { line: "The Lord bless you and keep you.", by: "ai" as const };
    // Inside the sermon: nothing to add.
    expect(settleClosing(sermon, { ...blessing, startSeconds: 2500, endSeconds: 2515 })).toEqual({ endSeconds: sermon.endSeconds, closing: null });
    // Runs past the sermon's end, or starts right after it: the sermon just ends after it, one segment, no second cut.
    for (const startSeconds of [2510, sermon.endSeconds + 1.5]) {
      const settled = settleClosing(sermon, { ...blessing, startSeconds, endSeconds: 2540 });
      expect(settled).toEqual({ endSeconds: 2540, closing: null });
      expect(finalPlan(settled.closing, settled.endSeconds).keeps).toHaveLength(1);
    }
    // Before the sermon starts (a blessing in the welcome): ignored.
    expect(settleClosing(sermon, { ...blessing, startSeconds: 50, endSeconds: 60 }).closing).toBeNull();
  });

  test("the model's prompt states the rule", () => {
    expect(BENEDICTION_SYSTEM).toContain("Rule: the edit always ends with the benediction.");
    expect(BENEDICTION_SYSTEM).toMatch(/between the sermon's end and the benediction \(communion.*\) is removed/);
  });
});
