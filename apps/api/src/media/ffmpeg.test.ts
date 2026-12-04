import { describe, expect, test } from "bun:test";
import { extractAudioArgs, measureLoudnessArgs, reelArgs, renderEditArgs, renderTarget } from "./ffmpeg.ts";

describe("ffmpeg argument builders", () => {
  test("reel cuts the requested range, crops steadily at the given x and overlays the captions", () => {
    const args = reelArgs({
      input: "in.mp4",
      output: "out.mp4",
      startSeconds: 12.5,
      endSeconds: 57.25,
      frame: { framing: "crop", x: 640, width: 608, height: 1080 },
      captions: { list: "captions.ffconcat", top: 1260 },
    });
    expect(args[args.indexOf("-ss") + 1]).toBe("12.500");
    expect(args[args.indexOf("-t") + 1]).toBe("44.750");
    const graph = args[args.indexOf("-filter_complex") + 1]!;
    expect(graph).toContain("crop=608:1080:640:0,scale=1080:1920");
    expect(graph).toContain("overlay=0:1260");
    expect(args).toContain("captions.ffconcat");
  });

  test("INV-render: the edit keeps the recording's frame (never upscales) and caps 4K at 1080p", () => {
    expect(renderTarget({ width: 1920, height: 1080, fps: "30000/1001" })).toEqual({ width: 1920, height: 1080, fps: "30000/1001" });
    expect(renderTarget({ width: 3840, height: 2160, fps: "60/1" })).toEqual({ width: 1920, height: 1080, fps: "60" });
    // A real recording's average rate (Nov 29 service): snapped, so the master keeps a standard time base.
    expect(renderTarget({ width: 1920, height: 1080, fps: "477960000/15948227" }).fps).toBe("30000/1001");
    expect(renderTarget({ width: 1920, height: 1080, fps: "15/1" }).fps).toBe("15");
    expect(renderTarget({ width: 1280, height: 720, fps: "0/0" })).toEqual({ width: 1280, height: 720, fps: "30" });
  });

  test("INV-render: loudness is measured on the same audio the render normalizes, from the same stream", () => {
    const plan = { startSeconds: 10, endSeconds: 70, keeps: [{ startSeconds: 0, endSeconds: 60 }] };
    const graph = (args: string[]) => args[args.indexOf("-filter_complex") + 1]!;
    const chain = (g: string) => g.slice(g.lastIndexOf("[sa]") + 4).split(",loudnorm")[0];
    const render = renderEditArgs({ raw: "raw.mov", plan, target: { width: 1280, height: 720, fps: "30" }, loudness: null, output: "o.mp4" });
    const measured = chain(graph(measureLoudnessArgs("raw.mov", plan)));
    expect(measured).toContain("channel_layouts=stereo");
    expect(chain(graph(render).split(";").find((p) => p.startsWith("[sa]"))!)).toBe(measured);
    // Analysis reads the first audio stream, as measure and render do.
    expect(extractAudioArgs("raw.mov", "a.wav").join(" ")).toContain("-map 0:a:0");
  });
});
