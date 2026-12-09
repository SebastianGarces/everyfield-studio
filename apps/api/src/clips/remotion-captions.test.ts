import { describe, expect, test } from "bun:test";
import { CAPTION_STYLE_IDS, type CaptionLayerProps, REGIONS, SAFE_ZONE } from "@studio/captions";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../media/ffmpeg.ts";
import { captionBundle, captionRenderer, captionStyle, fpsArg, parseRate, sentenceCaseLines } from "./remotion-captions.ts";

describe("caption renderer settings", () => {
  test("STUDIO_CAPTION_RENDERER defaults to the resvg pipeline; only resvg or remotion are accepted", () => {
    expect(captionRenderer({})).toBe("resvg");
    expect(captionRenderer({ STUDIO_CAPTION_RENDERER: "remotion" })).toBe("remotion");
    expect(() => captionRenderer({ STUDIO_CAPTION_RENDERER: "chrome" })).toThrow();
  });

  test("AC:default-style STUDIO_CAPTION_STYLE picks a style; blank means none chosen (the default look); unknown ones are rejected", () => {
    expect(captionStyle({})).toBeNull();
    expect(captionStyle({ STUDIO_CAPTION_STYLE: " " })).toBeNull();
    expect(captionStyle({ STUDIO_CAPTION_STYLE: "Bold" })).toBe("Bold");
    expect(() => captionStyle({ STUDIO_CAPTION_STYLE: "Comic" })).toThrow();
  });

  test("NTSC rates stay exact, so layer frames land on the cut's frames", () => {
    expect(parseRate("30000/1001")).toBe(30000 / 1001);
    expect(parseRate("477960000/15948227")).toBe(30000 / 1001);
    expect(fpsArg(30000 / 1001)).toBe("30000/1001");
    expect(fpsArg(25)).toBe("25");
  });
});

describe("sentence case from the transcript", () => {
  test("caption words take the transcript's casing; retyped words are lower-cased, capitalised after a sentence end; counts never change", () => {
    const transcript = [
      { text: "I", startSeconds: 100.4 },
      { text: "think", startSeconds: 100.48 },
      { text: "God", startSeconds: 100.8 },
      { text: "saves.", startSeconds: 101.1 },
      { text: "Jesus", startSeconds: 101.5 },
      { text: "wept.", startSeconds: 101.9 },
    ];
    const lines = [
      { text: "I THINK GOD SAVES.", startSeconds: 0.4, endSeconds: 1.4, words: [0.4, 0.48, 0.8, 1.1] },
      // "WEPT." retyped by the pastor as "CRIED." and "AMEN" added: no transcript match.
      { text: "JESUS CRIED. AMEN", startSeconds: 1.5, endSeconds: 2.5, words: [1.5, 1.9, 2.2] },
    ];
    const out = sentenceCaseLines(lines, transcript, 100);
    expect(out.map((l) => l.text)).toEqual(["I think God saves.", "Jesus cried. Amen"]);
    expect(out.map((l) => l.words)).toEqual(lines.map((l) => l.words));
  });
});

const FPS = 30000 / 1001;
const LONG = "When Our Greatest Problem Was Never Ignorance but the Hearts We Carry Into Every Room";

/** Worst case for space: a long title, a logo, a speaker and church name, scripture, a long caption line. */
function worstCase(display: "card" | "tag", logo: string): CaptionLayerProps {
  return {
    fps: FPS,
    durationSeconds: 8,
    noScrims: true,
    title: LONG,
    showTitle: true,
    speaker: "Pastor Alexandra Montgomery-Whitfield",
    brand: { name: "Vertical Church of the Valley", colors: ["#e0457b", "#2a9d8f"], logo, font: undefined },
    scripture: { reference: "1 Corinthians 13:4-7", text: "Love is patient, love is kind. It does not envy, it does not boast.", display, startSeconds: 0.5, endSeconds: 7.5 },
    lines: [
      { text: "UNDERSTANDABLY EVERYTHING WE EXPERIENCED WAS EXTRAORDINARY", startSeconds: 0.2, endSeconds: 7.8, words: [0.2, 1, 2, 3, 4, 5, 6] },
    ],
  };
}

/** Bounding box of pixels with alpha above `min` in an RGBA PNG (1080x1920). */
async function inkBox(png: string, min = 48) {
  const stdout = await new Response(Bun.spawn(["ffmpeg", "-v", "error", "-i", png, "-f", "rawvideo", "-pix_fmt", "rgba", "-"], { stdout: "pipe" }).stdout).bytes();
  let left = Infinity, top = Infinity, right = -1, bottom = -1;
  for (let y = 0; y < 1920; y++)
    for (let x = 0; x < 1080; x++)
      if (stdout[(y * 1080 + x) * 4 + 3]! > min) {
        if (x < left) left = x;
        if (x > right) right = x;
        if (y < top) top = y;
        if (y > bottom) bottom = y;
      }
  return { left, top, right: right + 1, bottom: bottom + 1 };
}

describe("safe zone, measured on rendered frames", () => {
  test(
    "AC:safe-zone every style keeps captions, title, logo, lower third and scripture inside the safe zone (Chrome render, scrims off)",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "studio-safezone-"));
      try {
        // A placeholder logo: a wide synthetic PNG (the logo box must contain any aspect ratio).
        const logoPng = join(dir, "logo.png");
        await run("ffmpeg", ["-y", "-f", "lavfi", "-i", "color=c=white:s=600x200", "-frames:v", "1", logoPng]);
        const logo = `data:image/png;base64,${Buffer.from(await Bun.file(logoPng).arrayBuffer()).toString("base64")}`;
        const { renderStill, selectComposition } = await import("@remotion/renderer");
        const serveUrl = await captionBundle({});
        for (const id of CAPTION_STYLE_IDS) {
          for (const display of ["card", "tag"] as const) {
            const inputProps = worstCase(display, logo) as unknown as Record<string, unknown>;
            const composition = await selectComposition({ serveUrl, id, inputProps });
            // Frame 120 (4 s): lower third, scripture and a caption line are all up.
            const out = join(dir, `${id}-${display}.png`);
            await renderStill({ serveUrl, composition, inputProps, frame: 120, output: out, imageFormat: "png" });
            const b = await inkBox(out);
            // Not vacuous: something is drawn at the top (title/logo) and in the caption region.
            expect(b.top).toBeLessThan(REGIONS.title.top + 40);
            expect(b.bottom).toBeGreaterThan(REGIONS.captions.top);
            expect({ id, display, inside: b.left >= SAFE_ZONE.left && b.top >= SAFE_ZONE.top && b.right <= SAFE_ZONE.right && b.bottom <= SAFE_ZONE.bottom, b }).toEqual({ id, display, inside: true, b });
          }
        }
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
    300_000,
  );
});
