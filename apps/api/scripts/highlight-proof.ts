/**
 * Proof for the highlight colour: every caption style rendered (real Remotion) with a church's brand colours, once with
 * the default highlight (the main colour, made readable in its own hue) and once with a picked one. Counts the
 * frame's pixels near the colour the style should draw the spoken word in, so the frame is checked, not only looked at.
 *
 *   bun apps/api/scripts/highlight-proof.ts <out-dir> <main-hex> <second-hex> [logo.png]
 *
 * Writes <out-dir>/frames/highlight-<style>-<main|picked>.png and <out-dir>/highlight.json.
 */
import { CAPTION_STYLE_IDS, CAPTION_STYLES, resolveColors, toOklch } from "@studio/captions";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { captionBundle } from "../src/clips/remotion-captions.ts";
import { run } from "../src/media/ffmpeg.ts";

const [outDir, main, second, logoPath] = process.argv.slice(2);
if (!outDir || !main || !second) throw new Error("usage: highlight-proof.ts <out-dir> <main-hex> <second-hex> [logo.png]");
const work = join(outDir, "work");
await mkdir(join(outDir, "frames"), { recursive: true });
await mkdir(work, { recursive: true });
const logo = logoPath ? `data:image/png;base64,${Buffer.from(await Bun.file(logoPath).arrayBuffer()).toString("base64")}` : undefined;

const bg = join(work, "bg.png");
await run("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", "gradients=s=1080x1920:c0=0x3a4a5c:c1=0x8a7a66:x0=0:y0=0:x1=1080:y1=1920:nb_colors=2", "-frames:v", "1", bg]);

const FPS = 30;
const LINE = { text: "We have been trying to play God", startSeconds: 0.5, endSeconds: 4, words: [0.5, 0.9, 1.3, 1.7, 2.1, 2.5, 2.9] };
const hex = (c: string) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)) as [number, number, number];

const { renderStill, selectComposition } = await import("@remotion/renderer");
const serveUrl = await captionBundle({});
const rows: unknown[] = [];
for (const [variant, highlight] of [["main", undefined], ["picked", second]] as const) {
  for (const id of CAPTION_STYLE_IDS) {
    const brand = { name: "Grace Church", colors: [main, second], ...(highlight ? { highlight } : {}), ...(logo ? { logo } : {}) };
    const colors = resolveColors(id, brand);
    const info = CAPTION_STYLES[id];
    // What the style colours the spoken word with: its text, or the box behind it (Karaoke); Pop and Clean colour none.
    const expected = info.spoken === "text" ? colors.spokenText : info.spoken === "box" ? colors.spokenBox.background : null;
    const inputProps = { fps: FPS, durationSeconds: 5, title: "We've Been Trying to Play God", showTitle: true, speaker: "Pastor Jordan Example", brand, lines: [LINE] } as unknown as Record<string, unknown>;
    const composition = await selectComposition({ serveUrl, id, inputProps });
    const layer = join(work, `hl-${id}-${variant}.png`);
    // 1.9 s: the fourth word ("trying") is being said.
    await renderStill({ serveUrl, composition, inputProps, frame: Math.round(1.9 * FPS), output: layer, imageFormat: "png" });
    const out = join(outDir, "frames", `highlight-${id}-${variant}.png`);
    await run("ffmpeg", ["-y", "-v", "error", "-i", bg, "-i", layer, "-filter_complex", "overlay=0:0", "-frames:v", "1", out]);
    let near = 0;
    if (expected) {
      const [er, eg, eb] = hex(expected);
      const px = await new Response(Bun.spawn(["ffmpeg", "-v", "error", "-i", layer, "-f", "rawvideo", "-pix_fmt", "rgba", "-"], { stdout: "pipe" }).stdout).bytes();
      for (let i = 0; i < px.length; i += 4) if (px[i + 3]! > 200 && Math.abs(px[i]! - er) + Math.abs(px[i + 1]! - eg) + Math.abs(px[i + 2]! - eb) < 30) near++;
    }
    const o = expected ? toOklch(expected) : null;
    const row = { style: id, variant, picked: highlight ?? `main (${main})`, spoken: info.spoken, drawnAs: expected, oklch: o && { l: +o.l.toFixed(3), c: +o.c.toFixed(3), h: +o.h.toFixed(1) }, pixelsInThatColour: near, notes: colors.notes };
    rows.push(row);
    console.log(`${id.padEnd(14)} ${variant.padEnd(7)} ${String(expected).padEnd(8)} px ${near} ${o ? `h ${o.h.toFixed(1)} c ${o.c.toFixed(3)}` : ""}`);
  }
}
await writeFile(join(outDir, "highlight.json"), JSON.stringify({ main, second, mainOklch: toOklch(main), rows }, null, 2));
