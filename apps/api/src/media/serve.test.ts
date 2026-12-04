import { describe, expect, test } from "bun:test";
import { parseRange } from "./serve.ts";

describe("INV-media: HTTP Range math (video seeking)", () => {
  test.each([
    ["bytes=0-99", 1000, { start: 0, end: 99 }],
    ["bytes=500-", 1000, { start: 500, end: 999 }],
    ["bytes=-100", 1000, { start: 900, end: 999 }],
    ["bytes=900-5000", 1000, { start: 900, end: 999 }], // end past the file is clamped
    ["bytes=-5000", 1000, { start: 0, end: 999 }],
    ["bytes=1000-", 1000, "unsatisfiable"],
    ["bytes=5-2", 1000, "unsatisfiable"],
    ["bytes=0-1,5-9", 1000, null], // multi-range: serve the whole file
    [null, 1000, null],
  ] as const)("%p of %p bytes", (header, size, expected) => {
    expect(parseRange(header, size)).toEqual(expected);
  });
});
