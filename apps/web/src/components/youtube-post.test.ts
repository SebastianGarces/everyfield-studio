import { describe, expect, test } from "bun:test";
import { turnsTooSoonAt, youTubeChoice } from "./youtube-post";

describe("Publish on (#16)", () => {
  const picked = { visibility: "private" as const, scheduled: true, when: "2026-12-06T10:00" };
  const at = new Date(picked.when).getTime();

  test("a time that was fine when picked is too soon once it is under 5 minutes away", () => {
    const early = youTubeChoice(picked, at - 10 * 60_000);
    expect(early.problem).toBeNull();
    expect(early.publishAt).toBe(new Date(at).toISOString());
    // The page asks again at this moment, without anyone touching the form.
    expect(turnsTooSoonAt(early)).toBe(at - 5 * 60_000);
    const later = youTubeChoice(picked, at - 4 * 60_000);
    expect(later).toEqual({ visibility: "private", publishAt: null, problem: "Pick a time at least 5 minutes from now." });
    expect(turnsTooSoonAt(later)).toBeNull();
  });

  test("nothing to wait for without a Publish on time", () => {
    expect(turnsTooSoonAt(youTubeChoice({ ...picked, scheduled: false }, at))).toBeNull();
  });
});
