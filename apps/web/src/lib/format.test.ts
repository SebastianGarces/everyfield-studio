import { describe, expect, test } from "bun:test";
import { formatDuration, formatPreachedOn } from "./format";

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
