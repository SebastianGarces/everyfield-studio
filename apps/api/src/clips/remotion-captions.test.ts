import { describe, expect, test } from "bun:test";
import { CAPTION_PLACEMENTS, CAPTION_STYLE_IDS, CAPTION_STYLES, type CaptionLayerProps, type CaptionPlacement, type CaptionStyleId, logoLayout, type LogoPosition, REGIONS, regionsFor, SAFE_ZONES, titleBox } from "@studio/captions";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../media/ffmpeg.ts";
import type { Clip, Db } from "@studio/db";
import type { AiModel } from "../ai/model.ts";
import { overlayTitle } from "./caption-look.ts";
import { captionBundle, captionRenderer, fpsArg, parseRate, plainCaptionError, recaseLegacyLines, renderCaptionLayer } from "./remotion-captions.ts";

describe("caption renderer settings", () => {
  test("AC:renderer-default STUDIO_CAPTION_RENDERER unset means Remotion (styles and branding); resvg is the kill switch; nothing else is accepted", () => {
    expect(captionRenderer({})).toBe("remotion");
    expect(captionRenderer({ STUDIO_CAPTION_RENDERER: " " })).toBe("remotion");
    expect(captionRenderer({ STUDIO_CAPTION_RENDERER: "resvg" })).toBe("resvg");
    expect(captionRenderer({ STUDIO_CAPTION_RENDERER: "REMOTION" })).toBe("remotion");
    expect(() => captionRenderer({ STUDIO_CAPTION_RENDERER: "chrome" })).toThrow();
  });

  test("a failed caption layer shows the pastor one plain line, not Remotion's error", () => {
    const DOWNLOAD = "Studio couldn't download the browser it draws captions with. Check the internet connection, then try the clip again.";
    const download = new Error("Could not download Chrome Headless Shell from https://remotion.media/chromium-headless-shell-mac-arm64.zip: getaddrinfo ENOTFOUND remotion.media\nIf your network restricts outgoing traffic, allow the download hosts.");
    expect(plainCaptionError(download)).toBe(DOWNLOAD);
    // Not a download: a timeout thrown from the browser code, whose stack names the browser folder, isn't mislabelled.
    const timeout = new Error("Timed out after 30000ms while waiting for the page to load. Could not render frame 12.");
    timeout.stack = `Error: ${timeout.message}\n    at waitForReady (/app/node_modules/@remotion/renderer/dist/browser/BrowserPage.js:120:11)`;
    expect(plainCaptionError(timeout)).toMatch(/^Studio couldn't draw this clip's captions\./);
    expect(plainCaptionError(new Error("Chrome Headless Shell is not available for Windows for arm64 architecture."))).not.toBe(DOWNLOAD);
    expect(plainCaptionError(new Error("Composition Bold threw: TypeError: x is undefined\n  at ..."))).toMatch(/^Studio couldn't draw this clip's captions\. .+worker log\.$/);
  });

  test("a render waits at most the deadline for the AI's short title, then goes on without it", async () => {
    let stopped = false;
    const hung: AiModel = {
      name: "hung model",
      generate: (_input, opts) =>
        new Promise((_resolve, reject) => opts?.signal?.addEventListener("abort", () => ((stopped = true), reject(opts.signal!.reason)), { once: true })),
    };
    const clip = { title: "When the greatest problem of all was never what we knew but who we loved", shortTitle: null, shortTitleFor: null } as unknown as Clip;
    const started = performance.now();
    const logged: string[] = [];
    const got = await overlayTitle(null as unknown as Db, clip, hung, { timeoutMs: 50, log: (m) => logged.push(m) });
    expect(performance.now() - started).toBeLessThan(1000);
    expect(got.shortTitle).toBeNull();
    expect(got.note).toMatch(/took over/);
    expect(stopped).toBe(true);
    // The deadline is reported once, in the note: the aborted call doesn't also log "short title failed".
    await new Promise((r) => setTimeout(r, 0));
    expect(logged).toEqual([]);
  });

  test("NTSC rates stay exact, so layer frames land on the cut's frames", () => {
    expect(parseRate("30000/1001")).toBe(30000 / 1001);
    expect(parseRate("477960000/15948227")).toBe(30000 / 1001);
    expect(fpsArg(30000 / 1001)).toBe("30000/1001");
    expect(fpsArg(25)).toBe("25");
  });
});

describe("recasing captions stored in capitals (clips made before captions kept their case)", () => {
  const transcript = [
    { text: "Thank", startSeconds: 10.0 },
    { text: "you,", startSeconds: 10.3 },
    { text: "Brian,", startSeconds: 10.6 },
    { text: "I", startSeconds: 11.0 },
    { text: "think", startSeconds: 11.2 },
    { text: "God", startSeconds: 11.5 },
    { text: "saves.", startSeconds: 11.8 },
  ];

  test("AC:CAPTION-CASE-4 only a word that is exactly the transcript word in capitals is recased; a retyped word stays exactly as stored", () => {
    const lines = [
      // "BRIAN," retyped by a person as "BRYAN,": not the transcript's word, so it is left in capitals for them to fix.
      { text: "THANK YOU, BRYAN,", startSeconds: 0, endSeconds: 0.9, words: [0, 0.3, 0.6] },
      // "SAVES." retyped as "Saves!" and a word added: neither matches, both stay as stored.
      { text: "I THINK GOD Saves! AMEN", startSeconds: 1.0, endSeconds: 2.5, words: [1.0, 1.2, 1.5, 1.8, 2.2] },
    ];
    const out = recaseLegacyLines(lines, transcript, 10);
    expect(out.lines.map((l) => l.text)).toEqual(["Thank you, BRYAN,", "I think God Saves! AMEN"]);
    // "THANK", "YOU,", "THINK", "GOD": "I" already reads as the transcript does.
    expect(out.words).toBe(4);
    expect(out.lines.map((l) => l.words)).toEqual(lines.map((l) => l.words));
    // Running it again on its own output changes nothing.
    expect(recaseLegacyLines(out.lines, transcript, 10)).toEqual({ lines: out.lines, words: 0 });
  });
});

const FPS = 30000 / 1001;
const LONG = "When Our Greatest Problem Was Never Ignorance but the Hearts We Carry Into Every Room";

/** Worst case for space: a long title, a logo, a speaker and church name, scripture, a long caption line. */
function worstCase(display: "card" | "tag", logo: string, placement: CaptionPlacement): CaptionLayerProps {
  return {
    placement,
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

const rgba = async (png: string) => new Response(Bun.spawn(["ffmpeg", "-v", "error", "-i", png, "-f", "rawvideo", "-pix_fmt", "rgba", "-"], { stdout: "pipe" }).stdout).bytes();

/**
 * Bounding box of pixels with alpha above `min` in an RGBA PNG (1080x1920), within rows `[y0, y1)` and right of `x0`.
 * `light`: ignore near-black pixels (text outlines and shadows, a card's hard drop shadow).
 */
async function inkBox(png: string, min = 48, o: { y0?: number; y1?: number; x0?: number; light?: boolean } = {}) {
  const stdout = await rgba(png);
  let left = Infinity, top = Infinity, right = -1, bottom = -1;
  for (let y = o.y0 ?? 0; y < (o.y1 ?? 1920); y++)
    for (let x = o.x0 ?? 0; x < 1080; x++) {
      const i = (y * 1080 + x) * 4;
      if (stdout[i + 3]! > min && (!o.light || Math.max(stdout[i]!, stdout[i + 1]!, stdout[i + 2]!) > 60)) {
        if (x < left) left = x;
        if (x > right) right = x;
        if (y < top) top = y;
        if (y > bottom) bottom = y;
      }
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
          for (const [placement, display] of CAPTION_PLACEMENTS.flatMap((p) => (["card", "tag"] as const).map((d) => [p, d] as const))) {
            const SAFE_ZONE = SAFE_ZONES[placement];
            const inputProps = worstCase(display, logo, placement) as unknown as Record<string, unknown>;
            const composition = await selectComposition({ serveUrl, id, inputProps });
            // Entrances (frames 1, 3, 8, 20), everything up (120: lower third, scripture, a caption line), the
            // lower third leaving (200) and scripture leaving (230).
            for (const frame of [1, 3, 8, 20, 120, 200, 230]) {
              const out = join(dir, `${id}-${placement}-${display}-${frame}.png`);
              await renderStill({ serveUrl, composition, inputProps, frame, output: out, imageFormat: "png" });
              const b = await inkBox(out);
              if (frame === 120) {
                // Not vacuous: something is drawn at the top (title/logo) and in the caption region.
                expect(b.top).toBeLessThan(REGIONS.title.top + 40);
                expect(b.bottom).toBeGreaterThan(REGIONS.captions.top);
              }
              expect({ id, placement, display, frame, inside: b.left >= SAFE_ZONE.left && b.top >= SAFE_ZONE.top && b.right <= SAFE_ZONE.right && b.bottom <= SAFE_ZONE.bottom, b }).toEqual({ id, placement, display, frame, inside: true, b });
            }
          }
        }
        // A very long title (no short title) with a logo and a scripture card: the top block stays inside its region.
        for (const [id, placement] of CAPTION_STYLE_IDS.flatMap((id) => CAPTION_PLACEMENTS.map((p) => [id, p] as const))) {
          const inputProps = {
            ...worstCase("card", logo, placement),
            title: Array.from({ length: 4 }, () => LONG).join(" "),
            speaker: undefined,
            brand: { colors: ["#e0457b"], logo },
            lines: [],
          } as unknown as Record<string, unknown>;
          const composition = await selectComposition({ serveUrl, id, inputProps });
          const out = join(dir, `${id}-${placement}-longtitle.png`);
          await renderStill({ serveUrl, composition, inputProps, frame: 120, output: out, imageFormat: "png" });
          // Solid ink only: panels and text are opaque; soft shadows (at most 35% alpha) may spill a few px, and
          // stay inside the safe zone (checked above).
          const b = await inkBox(out, 128);
          // The title block's box (the logo sits top left, above the title, inside it).
          const r = { ...REGIONS.title, ...titleBox(placement) };
          const { logo: logoBox } = logoLayout({ aspect: 3, placement, hasTag: false, hasLowerThird: false });
          expect(b.bottom).toBeGreaterThan(logoBox.bottom); // the title and card are drawn, not just the logo
          expect({ id, placement, inside: b.left >= r.left && b.top >= r.top && b.right <= r.right && b.bottom <= r.bottom, b }).toEqual({ id, placement, inside: true, b });
        }
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
    900_000,
  );
});

describe("centred placement, measured on rendered frames", () => {
  test(
    "AC:placement centred: every style's captions and title sit within 2 px of the frame's centre line, with and without the scripture tag or a logo (Chrome render)",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "studio-centre-"));
      try {
        const logoPng = join(dir, "logo.png");
        await run("ffmpeg", ["-y", "-f", "lavfi", "-i", "color=c=white:s=300x120", "-frames:v", "1", logoPng]);
        const logo = `data:image/png;base64,${Buffer.from(await Bun.file(logoPng).arrayBuffer()).toString("base64")}`;
        const { renderStill, selectComposition } = await import("@remotion/renderer");
        const serveUrl = await captionBundle({});
        const line = (text: string) => ({ text, startSeconds: 0.2, endSeconds: 3.4, words: text.split(" ").map((_, i) => 0.2 + i * 0.3) });
        const cases = [
          { name: "short", line: line("to play God in it"), tag: false, logo: false },
          { name: "long, tag", line: line("Understandably everything we experienced together was extraordinary grace again"), tag: true, logo: false },
          { name: "short, logo", line: line("to play God in it"), tag: false, logo: true },
          { name: "short, logo top centre", line: line("to play God in it"), tag: false, logo: true, logoPosition: "topCenter" as LogoPosition },
          { name: "short, logo top right", line: line("to play God in it"), tag: false, logo: true, logoPosition: "topRight" as LogoPosition },
          { name: "long, tag, logo bottom left", line: line("Understandably everything we experienced together was extraordinary grace again"), tag: true, logo: true, logoPosition: "bottomLeft" as LogoPosition },
        ];
        const offset = (b: { left: number; right: number }) => (b.left + b.right) / 2 - 540;
        for (const id of CAPTION_STYLE_IDS) {
          for (const c of cases) {
            const inputProps = {
              fps: 30,
              durationSeconds: 3.5,
              noScrims: true,
              title: "We've Been Trying to Play God",
              showTitle: true,
              brand: { colors: ["#e0457b"], ...(c.logo ? { logo, logoPosition: c.logoPosition } : {}) },
              ...(c.tag ? { scripture: { reference: "Genesis 3:5", display: "tag", startSeconds: 0, endSeconds: 3.5 } } : {}),
              lines: [c.line],
            } as unknown as Record<string, unknown>;
            // Whole-line styles with the middle word spoken (a highlight box on an end word sits on one side); word-by-
            // word styles once every word is up.
            const w = c.line.words;
            const t = CAPTION_STYLES[id].reveal === "whole" ? w[Math.floor(w.length / 2)]! + 0.2 : w.at(-1)! + 0.6;
            const composition = await selectComposition({ serveUrl, id, inputProps });
            const out = join(dir, `${id}-${c.name}.png`);
            await renderStill({ serveUrl, composition, inputProps, frame: Math.round(t * 30), output: out, imageFormat: "png" });
            // A bottom logo may sit inside the caption region, above the style's tallest captions: measure them from under it.
            const lay = c.logo ? logoLayout({ position: "logoPosition" in c ? c.logoPosition : undefined, aspect: 300 / 120, hasTag: c.tag, hasLowerThird: false, style: id }) : null;
            const caps = regionsFor(c.tag).captions;
            const capsTop = lay && lay.logo.bottom > caps.top ? lay.logo.bottom + 1 : caps.top;
            const captions = offset(await inkBox(out, 48, { y0: capsTop, y1: caps.bottom, light: true }));
            // The title: its card with every opaque pixel, or without near-black ones; one of them is the card itself
            // (On air's dark accent bar and Bold's hard drop shadow each sit on one side by design).
            // A top logo sits above the title, never beside it: the title is measured from under it, across the whole width.
            const band = { y0: lay?.titleTop ?? REGIONS.title.top, y1: REGIONS.lowerLeft.top };
            const title = Math.min(Math.abs(offset(await inkBox(out, 128, band))), Math.abs(offset(await inkBox(out, 48, { ...band, light: true }))));
            expect({ id, case: c.name, captions: Math.abs(captions) <= 2, title: title <= 2, offsets: [captions, title] }).toEqual({ id, case: c.name, captions: true, title: true, offsets: [captions, title] });
          }
        }
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
    300_000,
  );
});

/** Every frame of a PNG sequence (ffmpeg image2 input args) as raw RGBA, one Uint8Array per frame. */
async function rgbaFrames(input: string[]): Promise<Uint8Array[]> {
  const buf = await new Response(Bun.spawn(["ffmpeg", "-v", "error", ...input, "-f", "rawvideo", "-pix_fmt", "rgba", "-"], { stdout: "pipe" }).stdout).bytes();
  const size = 1080 * 1920 * 4;
  return Array.from({ length: buf.length / size }, (_, i) => buf.subarray(i * size, (i + 1) * size));
}

/** Pixel-identical check: draw every frame plainly, then through `renderCaptionLayer` (unique frames + links). */
async function expectUniqueFramesIdentical(ids: readonly CaptionStyleId[], fps: number, durationSeconds: number) {
  const dir = await mkdtemp(join(tmpdir(), "studio-uniq-"));
  try {
    const { renderFrames, selectComposition } = await import("@remotion/renderer");
    const serveUrl = await captionBundle({});
    // The title entrance, the On air lower third in (0.3 s) and out (6.5 s), scripture in and out, words 1 to 6
    // frames apart at 29.97 fps (Pop's spring and Clean's fade overlap the next word).
    const props = {
      title: "Grace Changes Everything",
      showTitle: true,
      speaker: "Pastor Example",
      brand: { name: "Example Church" },
      scripture: { reference: "John 3:16", text: "For God so loved the world.", display: "card" as const, startSeconds: 2, endSeconds: 5 },
      lines: [
        { text: "GRACE IS NOT A REWARD", startSeconds: 0.2, endSeconds: 2.0, words: [0.2, 0.5, 0.55, 0.6, 1.4] },
        { text: "IT IS A GIFT", startSeconds: 2.0, endSeconds: 4.0, words: [2.0, 2.04, 2.5, 3.0] },
        { text: "FOR EVERYONE WHO ASKS", startSeconds: 4.5, endSeconds: 7.4, words: [4.5, 5.0, 6.0, 7.38] },
      ],
    };
    for (const id of ids) {
      const full = join(dir, `${id}-full`);
      const layerProps = { ...props, fps, durationSeconds } as unknown as Record<string, unknown>;
      const composition = await selectComposition({ serveUrl, id, inputProps: layerProps });
      await renderFrames({ serveUrl, composition, inputProps: layerProps, imageFormat: "png", outputDir: full, onStart: () => {}, onFrameUpdate: () => {} });
      const names = (await Array.fromAsync(new Bun.Glob("*.png").scan(full))).sort();
      const m = names[0]!.match(/^(.*?)(\d+)\.png$/)!;
      const a = await rgbaFrames(["-framerate", fpsArg(fps), "-start_number", "0", "-i", join(full, `${m[1]}%0${m[2]!.length}d.png`)]);
      const work = join(dir, `${id}-uniq`);
      const layer = await renderCaptionLayer({ style: id, props, fps, durationSeconds, workDir: work, env: {} });
      const b = await rgbaFrames(layer.layerInput);
      expect(b.length).toBe(a.length);
      const differ = a.flatMap((fa, i) => (Buffer.compare(Buffer.from(fa), Buffer.from(b[i]!)) === 0 ? [] : [i]));
      expect({ id, fps, drawn: layer.drawn < layer.frames, differ }).toEqual({ id, fps, drawn: true, differ: [] });
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("drawing only the frames that change", () => {
  test(
    "AC:caption-timing every style: the layer drawn from unique frames is pixel-identical, frame for frame, to drawing every frame",
    () => expectUniqueFramesIdentical(CAPTION_STYLE_IDS, FPS, 8),
    600_000,
  );

  test(
    "AC:caption-timing at 59.94 fps (phone video) the springs take more frames, and the layer is still pixel-identical",
    // 7.6 s: past the lower third going out at 6.5 s plus its settle. Pop has the slowest springs (title pill, words).
    () => expectUniqueFramesIdentical(["Pop", "OnAir", "KaraokeBanner"], 60000 / 1001, 7.6),
    600_000,
  );
});

/**
 * Pixels that an outline changed well inside a letter: at least 3 px inside a flat patch of letter fill on the
 * outline-free twin (`noOutlines`), where the outlined frame differs. An outline only belongs outside the letters, so
 * any such pixel is a line drawn inside one (where a font's overlapping pieces cross). Also returns how many pixels were
 * checked, so a frame with no letters can't pass.
 */
function linesInsideLetters(outlined: Uint8Array, plain: Uint8Array): { checked: number; inside: number } {
  const R = 3;
  const d = (a: Uint8Array, i: number, b: Uint8Array, j: number) =>
    Math.abs(a[i * 4]! - b[j * 4]!) + Math.abs(a[i * 4 + 1]! - b[j * 4 + 1]!) + Math.abs(a[i * 4 + 2]! - b[j * 4 + 2]!) + Math.abs(a[i * 4 + 3]! - b[j * 4 + 3]!);
  let checked = 0;
  let inside = 0;
  for (let y = R; y < 1920 - R; y++)
    for (let x = R; x < 1080 - R; x++) {
      const i = y * 1080 + x;
      // Letter fill: drawn and not a dark shadow (Bold's hard drop shadow is flat too, and an outline may cover it).
      if (plain[i * 4 + 3]! < 100 || plain[i * 4]! + plain[i * 4 + 1]! + plain[i * 4 + 2]! < 90) continue;
      let flat = true;
      for (let dy = -R; dy <= R && flat; dy++) for (let dx = -R; dx <= R; dx++) if (d(plain, i, plain, i + dy * 1080 + dx) > 12) { flat = false; break; }
      if (!flat) continue;
      checked++;
      if (d(outlined, i, plain, i) > 30) inside++;
    }
  return { checked, inside };
}

describe("outlines, measured on rendered frames", () => {
  test(
    "AC:glyph-outline every style draws its outline outside the letters only: no lines inside them, with the fonts whose letters overlap (Chrome render)",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "studio-outline-"));
      try {
        const { renderStill, selectComposition } = await import("@remotion/renderer");
        const serveUrl = await captionBundle({});
        // Montserrat, Inter and Playfair are variable fonts: their letters are built from overlapping pieces (Karaoke's
        // 2 px stroke over the fill drew ~550 px of lines inside "We have been" in Montserrat). Frame 21 (0.7 s): words
        // spoken, one being spoken, and the rest still to come (Karaoke dims those to 62%), each drawn differently.
        for (const font of [undefined, "Montserrat", "Inter", "Playfair"] as const) {
          for (const id of CAPTION_STYLE_IDS) {
            const props: CaptionLayerProps = {
              fps: 30,
              durationSeconds: 4,
              noScrims: true,
              brand: { colors: ["#3b6cf6"], font },
              lines: [{ text: "We have been trying to play God", startSeconds: 0, endSeconds: 4, words: [0, 0.2, 0.4, 0.6, 2.0, 2.2, 2.4] }],
            };
            const frames: Uint8Array[] = [];
            for (const noOutlines of [false, true]) {
              const inputProps = { ...props, noOutlines } as unknown as Record<string, unknown>;
              const composition = await selectComposition({ serveUrl, id, inputProps });
              const out = join(dir, `${id}-${font}-${noOutlines}.png`);
              await renderStill({ serveUrl, composition, inputProps, frame: 21, output: out, imageFormat: "png" });
              frames.push(await rgba(out));
            }
            const r = linesInsideLetters(frames[0]!, frames[1]!);
            expect({ id, font, letters: r.checked > 0, inside: r.inside }).toEqual({ id, font, letters: true, inside: 0 });
          }
        }
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
    600_000,
  );
});
