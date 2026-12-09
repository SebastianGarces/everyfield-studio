/**
 * Measure how far each caption style's captions and title sit from the frame's centre line, on real Remotion stills.
 *
 *   bun apps/api/scripts/measure-centering.ts <out-dir> [label]
 *
 * Renders every style with the title on and a short or long caption line, each with and without the
 * scripture tag, plus a logo case, in one placement (default: the props' default). Synthetic props only. Writes <out-dir>/<label>/*.png and
 * <out-dir>/<label>.json: per case, the ink box (alpha > 48, near-black shadow and stroke pixels ignored) and its
 * horizontal centre minus 540.
 */
import { CAPTION_STYLE_IDS, CAPTION_STYLES, type CaptionLayerProps, type CaptionStyleId, logoLayout, REGIONS, regionsFor } from "@studio/captions";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { captionBundle } from "../src/clips/remotion-captions.ts";
import { run } from "../src/media/ffmpeg.ts";

const [outDir, label = "run", placementArg] = process.argv.slice(2);
if (!outDir) throw new Error("usage: measure-centering.ts <out-dir> [label] [center|clearButtons]");
const placement = placementArg as "center" | "clearButtons" | undefined;
const dir = join(outDir, label);
await mkdir(dir, { recursive: true });

const FPS = 30;
const line = (text: string) => ({ text, startSeconds: 0.2, endSeconds: 3.4, words: text.split(" ").map((_, i) => 0.2 + i * 0.3) });
const SHORT = line("to play God in it");
const LONG = line("Understandably everything we experienced together was extraordinary grace again");
const TITLE = "We've Been Trying to Play God";

const logoPng = join(dir, "logo.png");
await run("ffmpeg", ["-y", "-f", "lavfi", "-i", "color=c=white:s=300x120", "-frames:v", "1", logoPng]);
const logo = `data:image/png;base64,${Buffer.from(await Bun.file(logoPng).arrayBuffer()).toString("base64")}`;

type Case = { name: string; tag: boolean; logo: boolean; line: typeof SHORT };
const cases: Case[] = [];
for (const tag of [false, true]) {
  cases.push({ name: `short${tag ? "-tag" : ""}`, tag, logo: false, line: SHORT });
  cases.push({ name: `long${tag ? "-tag" : ""}`, tag, logo: false, line: LONG });
}
cases.push({ name: "short-logo", tag: false, logo: true, line: SHORT });

function props(c: Case): CaptionLayerProps {
  return {
    fps: FPS,
    durationSeconds: 3.5,
    noScrims: true,
    title: TITLE,
    showTitle: true,
    brand: { name: "Example Church", colors: ["#e0457b"], logo: c.logo ? logo : undefined, font: undefined },
    // The tag shows in the lower left, under the captions' band.
    scripture: c.tag ? { reference: "Genesis 3:5", display: "tag", startSeconds: 0, endSeconds: 3.5 } : undefined,
    lines: [c.line],
    ...(placement ? { placement } : {}),
  };
}

/**
 * The frame to measure: styles that show the whole line, with the middle word spoken (a highlight box on the last
 * word would sit on one side); styles that reveal word by word, after the last word.
 */
const frameFor = (id: CaptionStyleId, c: Case) => {
  const w = c.line.words;
  const t = CAPTION_STYLES[id].reveal === "whole" ? w[Math.floor(w.length / 2)]! + 0.2 : w.at(-1)! + 0.6;
  return Math.round(t * FPS);
};

/**
 * Ink boxes inside the band `[y0, y1)` (right of `x0`). `light`: alpha > 48, near-black ignored (text shadows and
 * outlines, a card's hard drop shadow). `opaque`: alpha > 128, any colour (a card with its dark accent bar).
 */
async function inkBoxes(png: string, y0: number, y1: number, x0 = 0) {
  const px = await new Response(Bun.spawn(["ffmpeg", "-v", "error", "-i", png, "-f", "rawvideo", "-pix_fmt", "rgba", "-"], { stdout: "pipe" }).stdout).bytes();
  const light = { left: Infinity, right: -1 };
  const opaque = { left: Infinity, right: -1 };
  const grow = (b: typeof light, x: number) => ((b.left = Math.min(b.left, x)), (b.right = Math.max(b.right, x + 1)));
  for (let y = y0; y < y1; y++)
    for (let x = x0; x < 1080; x++) {
      const i = (y * 1080 + x) * 4;
      if (px[i + 3]! > 48 && Math.max(px[i]!, px[i + 1]!, px[i + 2]!) > 60) grow(light, x);
      if (px[i + 3]! > 128) grow(opaque, x);
    }
  return { light, opaque };
}

const { renderStill, selectComposition } = await import("@remotion/renderer");
const serveUrl = await captionBundle({});
type Row = { style: string; case: string; part: "captions" | "title"; left: number; right: number; center: number; offset: number; metric: "light" | "opaque"; other: number };
const rows: Row[] = [];
for (const id of CAPTION_STYLE_IDS) {
  for (const c of cases) {
    const inputProps = props(c) as unknown as Record<string, unknown>;
    const composition = await selectComposition({ serveUrl, id, inputProps });
    const output = join(dir, `${id}-${c.name}.png`);
    await renderStill({ serveUrl, composition, inputProps, frame: frameFor(id, c), output, imageFormat: "png" });
    // Captions: their region's band (either placement's regions share it). Title: above the lower-left stack, under
    // the logo when there is one (it sits above the title, never beside it).
    const caps = regionsFor(c.tag).captions;
    const parts = { captions: await inkBoxes(output, caps.top, caps.bottom), title: await inkBoxes(output, c.logo ? logoLayout({ aspect: 300 / 120, placement, hasTag: c.tag, hasLowerThird: false }).titleTop : REGIONS.title.top, REGIONS.lowerLeft.top) };
    for (const [part, boxes] of Object.entries(parts) as [Row["part"], Awaited<ReturnType<typeof inkBoxes>>][]) {
      const off = (b: { left: number; right: number }) => (b.left + b.right) / 2 - 540;
      // Captions: the light box (their outlines and shadows are symmetric anyway). Title: whichever box is nearer the
      // centre line (a dark accent bar or hard drop shadow sits on one side by design); the other is kept too.
      const metric = part === "title" && Math.abs(off(boxes.opaque)) < Math.abs(off(boxes.light)) ? "opaque" : "light";
      const b = boxes[metric];
      const center = (b.left + b.right) / 2;
      rows.push({ style: id, case: c.name, part, left: b.left, right: b.right, center, offset: center - 540, metric, other: off(boxes[metric === "light" ? "opaque" : "light"]) });
      console.log(`${id.padEnd(14)} ${c.name.padEnd(11)} ${part.padEnd(8)} ${metric.padEnd(6)} ink ${b.left}..${b.right} centre ${center.toFixed(1)} offset ${(center - 540).toFixed(1)}`);
    }
  }
}
await writeFile(join(outDir, `${label}.json`), JSON.stringify(rows, null, 2));
