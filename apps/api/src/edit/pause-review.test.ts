import { describe, expect, test } from "bun:test";
import type { NewAiUsage } from "@studio/db";
import { metered } from "../ai/metered.ts";
import { AiError, type AiBackend, NO_USAGE } from "../ai/model.ts";
import { type CachedDecision, reviewPauses } from "./pause-review.ts";
import { type EditPlan, planEdit, readPauses } from "./plan.ts";

/**
 * The model decides each pause the rules found (keep, shorten or cut); the rules still place every cut. Timings
 * modelled on "Take God Seriously": a line he lets land, a pause with a sip of water in it, then "Go ahead and take a
 * moment and pray." and the room's silent prayer. One transcript segment per word, as whisper.cpp writes.
 */
const words = (from: number, text: string) =>
  text.split(" ").map((w, i) => ({ startSeconds: from + i * 0.3, endSeconds: from + (i + 1) * 0.3, text: w }));
const transcript = [
  ...words(10, "But knowing that doesn't mean that it doesn't hurt."), // ends 13
  ...words(16.5, "And what the Lord is teaching me is grace."), // 16.5–19.2
  ...words(30, "We look to what Christ has done for us."), // ends 32.7
  ...words(36, "There is one more detail in chapter one."), // 36–38.4
  ...words(60, "Go ahead and take a moment and pray."), // ends 62.4
  ...words(100, "Father, forgive us."), // 100–100.9
];
const silences = [
  { startSeconds: 13, endSeconds: 16.5 }, // 3.5 s after "it doesn't hurt."
  { startSeconds: 32.7, endSeconds: 34 },
  { startSeconds: 34.4, endSeconds: 36 }, // a sip of water at 34–34.4
  { startSeconds: 62.4, endSeconds: 100 }, // the room prays
];
const range = { startSeconds: 0, endSeconds: 120 };
const pauses = () => readPauses(silences, transcript).pauses;
// Pause ids as the model sees them: 0 the line he lets land, 1 the sip, 2 the prayer.

/** A model that answers `answer` (or throws it, or never answers), through the metered wrapper as in the job. */
function modelAnswering(answer: unknown) {
  const rows: NewAiUsage[] = [];
  const prompts: string[] = [];
  const backend: AiBackend = {
    name: "fake model",
    async complete({ prompt }, { signal } = {}) {
      prompts.push(prompt);
      if (answer === "hang") await new Promise((_, reject) => signal?.addEventListener("abort", () => reject(signal.reason), { once: true }));
      if (answer instanceof Error) throw answer;
      return { output: answer, usage: NO_USAGE };
    },
  };
  return { model: metered(backend, async (r) => void rows.push(r), { sermonId: null }), rows, prompts };
}

const decide = (...d: [number, "keep" | "shorten" | "cut", number | null][]) => ({
  decisions: d.map(([id, action, keepSeconds]) => ({ id, action, keepSeconds, reason: `reason ${id}` })),
});

/** Seconds of the raw recording each cut removes. */
const cuts = (p: EditPlan) => p.keeps.slice(1).map((k, i) => [p.keeps[i]!.endSeconds, k.startSeconds]);
/** Every seam, in seconds of the raw recording, must sit outside every word. */
const seamsOnWords = (p: EditPlan) =>
  cuts(p)
    .flat()
    .filter((t) => transcript.some((w) => t > w.startSeconds && t < w.endSeconds));

describe("AC:EDIT-3 the model decides each pause; the rules place the cuts", () => {
  test("keep, shorten and cut are applied: the line lands with 1.5 s, the sip is cut, the prayer is whole", async () => {
    const { model, rows, prompts } = modelAnswering(decide([0, "shorten", 1.5], [1, "cut", null], [2, "keep", null]));
    const review = await reviewPauses(pauses(), transcript, range, model);
    const plan = planEdit(review.pauses, range.startSeconds, range.endSeconds);

    expect(review.by).toBe("ai");
    // 1.5 s left after "it doesn't hurt.", 0.35 s before "And what": the lead-in is the rules' beat.
    // The sip's pause goes down to the rules' 0.7 s beat; the prayer has no cut.
    expect(cuts(plan)).toEqual([
      [14.15, 16.15],
      [33.05, 35.65],
    ]);
    expect(plan.pausesKept.map((p) => [p.startSeconds, p.decision?.reason])).toEqual([[62.4, "reason 2"]]);
    expect(seamsOnWords(plan)).toEqual([]);
    // One call for the sermon, recorded in ai_usage; the model read the words either side and the sip.
    expect(rows.map((r) => [r.feature, r.ok])).toEqual([["pause_review", true]]);
    expect(prompts[0]).toContain("…But knowing that doesn't mean that it doesn't hurt.");
    expect(prompts[0]).toContain("a short sound with no words (0.4 s, 1.3 s in)");
  });

  test("AI off, a failed call or a timeout: the rules decide, the same plan each time", async () => {
    const rules = planEdit(pauses(), 0, 120);
    // The rules hold the prayer and cut the rest to the beat.
    expect(rules.pausesKept.map((p) => p.startSeconds)).toEqual([62.4]);
    expect(rules.pausesShortened).toBe(2);
    for (const model of [null, modelAnswering(new AiError("the Claude CLI exited 1")).model, modelAnswering("hang").model, modelAnswering({ nope: 1 }).model]) {
      const review = await reviewPauses(pauses(), transcript, range, model, { timeoutMs: 50 });
      expect(review.by).toBe("rules");
      expect(planEdit(review.pauses, 0, 120)).toEqual(rules);
    }
    // Without a transcript the model is not asked.
    const { model, prompts } = modelAnswering(decide([0, "keep", null]));
    expect((await reviewPauses(pauses(), null, range, model)).by).toBe("rules");
    expect(prompts).toEqual([]);
  });

  test("a pause it did not answer for, or an answer out of range, never puts a seam on a word", async () => {
    // No answer for the prayer: the rules keep it. A shorten longer than the pause is a keep; a negative one a cut.
    // An id it was not asked about is ignored.
    const { model } = modelAnswering(decide([0, "shorten", 99], [1, "shorten", -3], [7, "cut", null]));
    const review = await reviewPauses(pauses(), transcript, range, model);
    const plan = planEdit(review.pauses, 0, 120);
    expect(review.note).toContain("decided 2 of 3 pauses; the rules decided the rest");
    expect(plan.pausesKept.map((p) => p.startSeconds)).toEqual([13, 62.4]);
    expect(cuts(plan)).toEqual([[33.05, 35.65]]);
    expect(seamsOnWords(plan)).toEqual([]);
  });

  test("a seam never lands on the sip: a shortened pause takes the whole sound", async () => {
    // 2 s left would put the seam at 34.35, inside the sip (34–34.4): the cut starts before it instead.
    const { model } = modelAnswering(decide([0, "cut", null], [1, "shorten", 2], [2, "keep", null]));
    const plan = planEdit((await reviewPauses(pauses(), transcript, range, model)).pauses, 0, 120);
    expect(cuts(plan)).toContainEqual([34, 35.65]);
  });

  test("no piece under 2 s: a cut the model asks for is dropped when it would leave a sliver of speech", async () => {
    // "There is one more detail" is 2.4 s; cutting the sip pause and a 1.6 s pause right after it would leave 1.1 s.
    const extra = [...words(38.4 + 1.6, "In chapter two.")]; // 40–40.9, then a pause to 42.5
    const t = [...transcript.filter((w) => w.startSeconds < 36), ...words(36, "There is one."), ...extra, ...transcript.filter((w) => w.startSeconds >= 60)];
    const s = [...silences.slice(0, 3), { startSeconds: 36.9, endSeconds: 40 }, { startSeconds: 40.9, endSeconds: 42.5 }, silences[3]!];
    const { model } = modelAnswering(decide([0, "cut", null], [1, "cut", null], [2, "cut", null], [3, "cut", null], [4, "keep", null]));
    const plan = planEdit((await reviewPauses(readPauses(s, t).pauses, t, range, model)).pauses, 0, 120);
    expect(plan.keeps.slice(1, -1).filter((k) => k.endSeconds - k.startSeconds < 2)).toEqual([]);
  });

  test("a re-render reuses the decisions it already has and asks only about new pauses", async () => {
    const cached: CachedDecision[] = [
      { startSeconds: 13.1, endSeconds: 16.4, action: "keep", reason: "earlier", by: "ai", model: "fake model" },
      { startSeconds: 62.4, endSeconds: 100, action: "keep", reason: "earlier", by: "ai", model: "fake model" },
    ];
    const { model, prompts } = modelAnswering(decide([1, "cut", null]));
    const review = await reviewPauses(pauses(), transcript, range, model, { cached });
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain('<pause id="1"');
    expect(prompts[0]).not.toContain('<pause id="0"');
    expect(review.decided.map((d) => d.action)).toEqual(["keep", "keep", "cut"]);
  });
});
