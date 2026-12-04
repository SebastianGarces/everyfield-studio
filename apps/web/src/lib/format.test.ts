import { describe, expect, test } from "bun:test";
import { clockParts, formatClock, formatDuration, formatPreachedOn } from "./format";

describe("format", () => {
  test("preached-on dates never shift a day across time zones", () => {
    expect(formatPreachedOn("2026-12-06")).toBe("Dec 6, 2026");
  });
  test("durations", () => {
    expect(formatDuration(2460)).toBe("41m 00s");
    expect(formatDuration(3725)).toBe("1h 02m");
    expect(formatDuration(null)).toBe("—");
  });
});

describe("playback clock", () => {
  test("always shows the tenth, so the readout keeps one width while it ticks", () => {
    expect(formatClock(7)).toBe("0:07.0");
    expect(formatClock(7.34)).toBe("0:07.3");
    expect(formatClock(32.5)).toBe("0:32.5");
    const widths = new Set([0, 0.05, 1, 7.3, 9.96, 10, 19.9, 32.5].map((t) => formatClock(t).length));
    expect(widths.size).toBe(1);
    expect(formatClock(3725.2, true)).toBe("1:02:05.2");
    expect(clockParts(65.94)).toEqual({ h: 0, m: 1, s: 5, t: 9 });
  });
});
