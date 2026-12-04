import { describe, expect, test } from "bun:test";
import { reelArgs, renderTarget } from "./ffmpeg.ts";

describe("ffmpeg argument builders", () => {
  test("reel cuts the requested range and crops to 1080x1920", () => {
    const args = reelArgs("in.mp4", "out.mp4", 12.5, 57.25);
    expect(args[args.indexOf("-ss") + 1]).toBe("12.500");
    expect(args[args.indexOf("-t") + 1]).toBe("44.750");
    expect(args.join(" ")).toContain("crop=1080:1920");
  });

  test("INV-render: the edit keeps the recording's frame (never upscales) and caps 4K at 1080p", () => {
    expect(renderTarget({ width: 1920, height: 1080, fps: "30000/1001" })).toEqual({ width: 1920, height: 1080, fps: "30000/1001" });
    expect(renderTarget({ width: 3840, height: 2160, fps: "60/1" })).toEqual({ width: 1920, height: 1080, fps: "60/1" });
    expect(renderTarget({ width: 1280, height: 720, fps: "0/0" })).toEqual({ width: 1280, height: 720, fps: "30" });
  });
});
