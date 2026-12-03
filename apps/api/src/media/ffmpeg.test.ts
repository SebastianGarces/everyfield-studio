import { describe, expect, test } from "bun:test";
import { autoEditArgs, reelArgs } from "./ffmpeg.ts";

describe("ffmpeg argument builders", () => {
  test("auto edit concatenates every part in order", () => {
    const args = autoEditArgs(["open.mp4", "raw.mp4", "close.mp4"], "out.mp4");
    expect(args.filter((a, i) => args[i - 1] === "-i")).toEqual(["open.mp4", "raw.mp4", "close.mp4"]);
    expect(args.join(" ")).toContain("concat=n=3:v=1:a=1");
    expect(args.at(-1)).toBe("out.mp4");
  });

  test("auto edit refuses no inputs", () => {
    expect(() => autoEditArgs([], "out.mp4")).toThrow();
  });

  test("reel cuts the requested range and crops to 1080x1920", () => {
    const args = reelArgs("in.mp4", "out.mp4", 12.5, 57.25);
    expect(args[args.indexOf("-ss") + 1]).toBe("12.500");
    expect(args[args.indexOf("-t") + 1]).toBe("44.750");
    expect(args.join(" ")).toContain("crop=1080:1920");
  });
});
