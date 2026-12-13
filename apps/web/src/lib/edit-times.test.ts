import { describe, expect, test } from "bun:test";
import type { EditReport } from "@studio/shared";
import { editSermonEnd } from "./edit-times";

const report = { closingClipSeconds: 7.5 } as EditReport;

describe("AC:EDIT-BENEDICTION Compare end cues the edit at the sermon's end", () => {
  test("before the closing clip, and before the benediction when the edit ends on one", () => {
    expect(editSermonEnd({ durationSeconds: 2338, report })).toBe(2330.5);
    const withBenediction = { ...report, closingStartSeconds: 2969.1, closingEndSeconds: 2992.56, closingKeptSeconds: 23.46 };
    expect(editSermonEnd({ durationSeconds: 2361.46, report: withBenediction })).toBeCloseTo(2330.5, 6);
  });
});
