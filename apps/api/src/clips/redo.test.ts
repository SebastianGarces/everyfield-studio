import { describe, expect, test } from "bun:test";
import { redoPicks } from "./redo.ts";

const w = (startSeconds: number, endSeconds: number) => ({ startSeconds, endSeconds });

describe("new moments for a redo", () => {
  test("AC:REDO-7 a new moment never repeats a clip staying beside it", () => {
    const picks = [w(0, 40), w(45, 90), w(100, 140)];
    expect(redoPicks(picks, [w(30, 50)])).toEqual([w(100, 140)]);
    expect(redoPicks(picks, [])).toEqual(picks);
  });

  test("AC:REDO-6 Redo this one takes the free moment nearest the clip it replaces, else the picker's first", () => {
    const picks = [w(0, 40), w(45, 90), w(100, 140)];
    expect(redoPicks(picks, [w(0, 40)], w(95, 130))).toEqual([w(100, 140)]);
    expect(redoPicks(picks, [w(0, 40)], w(200, 240))).toEqual([w(45, 90)]);
    expect(redoPicks(picks, [w(0, 200)], w(95, 130))).toEqual([]);
  });
});
