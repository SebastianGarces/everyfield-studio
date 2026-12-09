/**
 * Proof for the logo's position and size: renders the caption layer (real Remotion, real fonts) for every position x
 * size, for Captions only and On air with the title on, the scripture tag on and (On air) a lower third, and measures
 * where each part landed. Synthetic props and background only; the logo is a path you pass (never committed).
 *
 *   bun apps/api/scripts/logo-proof.ts <logo.png> <out-dir> [--shapes]
 *
 * Writes <out-dir>/frames/<style>-<position>-<size>.png (the layer over a plain gradient), <out-dir>/measurements.json
 * and <out-dir>/contact-sheet.png. With --shapes it also measures a wide (4:1) and a tall (1:2) stand-in logo.
 *
 * How parts are told apart: each measuring render draws a magenta copy of the logo (same alpha, so the same trimmed
 * shape and layout) and only one other part (title; captions with the tag; the lower third), so every box is the ink of
 * one thing.
 */
import { CAPTION_PLACEMENTS, type CaptionPlacement, LOGO_POSITIONS, LOGO_SIZES, type LogoPosition, type LogoSize, logoLayout, titleBox } from "@studio/captions";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { captionBundle } from "../src/clips/remotion-captions.ts";
import { run } from "../src/media/ffmpeg.ts";

const args = process.argv.slice(2);
const [logoPath, outDir] = args.filter((a) => !a.startsWith("--"));
if (!logoPath || !outDir) throw new Error("usage: logo-proof.ts <logo.png> <out-dir> [--shapes]");
const shapes = args.includes("--shapes");
const work = join(outDir, "work");
const framesDir = join(outDir, "frames");
await mkdir(work, { recursive: true });
await mkdir(framesDir, { recursive: true });

const dataUrl = async (p: string) => `data:image/png;base64,${Buffer.from(await Bun.file(p).arrayBuffer()).toString("base64")}`;
/** The same alpha, every pixel magenta: the layout is identical and the logo's pixels are easy to pick out. */
async function magenta(src: string, name: string) {
  const out = join(work, `${name}-magenta.png`);
  await run("ffmpeg", ["-y", "-v", "error", "-i", src, "-vf", "format=rgba,geq=r=255:g=0:b=255:a='alpha(X,Y)'", "-frames:v", "1", out]);
  return out;
}
const logos: { name: string; real: string; magenta: string; frames: boolean }[] = [{ name: "church", real: logoPath, magenta: await magenta(logoPath, "church"), frames: true }];
if (shapes) {
  for (const [name, size] of [["wide-4x1", "800x200"], ["tall-1x2", "200x400"]] as const) {
    const p = join(work, `${name}.png`);
    await run("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", `color=c=white:s=${size}`, "-frames:v", "1", p]);
    logos.push({ name, real: p, magenta: await magenta(p, name), frames: false });
  }
}

const FPS = 30;
const FRAME = 90; // 3 s: the lower third (0.3–6.5 s), the scripture tag and a caption line are all on screen
const TITLE = "We've Been Trying to Play God";
const LINE = { text: "Understandably everything we experienced together was grace", startSeconds: 2, endSeconds: 5, words: [2, 2.3, 2.6, 2.9, 3.2, 3.5, 3.8, 4.1] };
const STYLES = ["CaptionsOnly", "OnAir"] as const;
type Style = (typeof STYLES)[number];

const props = (o: { style: Style; logo: string; position: LogoPosition; size: LogoSize; placement: CaptionPlacement; parts: { title?: boolean; captions?: boolean; lowerThird?: boolean }; scrims?: boolean }) => ({
  fps: FPS,
  durationSeconds: 8,
  noScrims: !o.scrims,
  title: TITLE,
  showTitle: o.parts.title ?? false,
  ...(o.parts.lowerThird ? { speaker: "Pastor Jordan Example" } : {}),
  brand: { name: o.parts.lowerThird ? "Grace Church" : "", colors: ["#1b2a6b", "#f2c14e"], logo: o.logo, logoPosition: o.position, logoSize: o.size },
  scripture: { reference: "Genesis 3:5", display: "tag", startSeconds: 0.5, endSeconds: 7.5 },
  lines: o.parts.captions ? [LINE] : [],
  placement: o.placement,
});

type Box = { left: number; top: number; right: number; bottom: number };
const EMPTY: Box = { left: Infinity, top: Infinity, right: -1, bottom: -1 };
/** Magenta (logo) and other ink boxes in a layer PNG, the other ink split at row `split` (captions above, tag below). */
async function boxes(png: string, split = 1920) {
  const px = await new Response(Bun.spawn(["ffmpeg", "-v", "error", "-i", png, "-f", "rawvideo", "-pix_fmt", "rgba", "-"], { stdout: "pipe" }).stdout).bytes();
  const logo = { ...EMPTY };
  const above = { ...EMPTY };
  const below = { ...EMPTY };
  const grow = (b: Box, x: number, y: number) => ((b.left = Math.min(b.left, x)), (b.right = Math.max(b.right, x + 1)), (b.top = Math.min(b.top, y)), (b.bottom = Math.max(b.bottom, y + 1)));
  for (let y = 0; y < 1920; y++)
    for (let x = 0; x < 1080; x++) {
      const i = (y * 1080 + x) * 4;
      const a = px[i + 3]!;
      if (a <= 128) continue;
      // Magenta, including the logo's anti-aliased edges (darker, still red = blue and no green).
      const isLogo = px[i]! > 90 && px[i + 1]! < 70 && px[i + 2]! > 90 && Math.abs(px[i]! - px[i + 2]!) < 40;
      grow(isLogo ? logo : y < split ? above : below, x, y);
    }
  const clean = (b: Box) => (b.right < 0 ? null : b);
  return { logo: clean(logo), above: clean(above), below: clean(below) };
}
const overlap = (a: Box | null, b: Box | null) => Boolean(a && b && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom);
const gapBetween = (a: Box | null, b: Box | null) => (a && b ? Math.max(b.top - a.bottom, a.top - b.bottom, b.left - a.right, a.left - b.right) : null);

const { renderStill, selectComposition } = await import("@remotion/renderer");
const serveUrl = await captionBundle({});
async function still(id: string, inputProps: Record<string, unknown>, out: string) {
  // PROOF_REUSE=1: measure again from the stills a previous run left in work/.
  if (process.env.PROOF_REUSE === "1" && (await Bun.file(out).exists())) return;
  const composition = await selectComposition({ serveUrl, id, inputProps });
  await renderStill({ serveUrl, composition, inputProps, frame: FRAME, output: out, imageFormat: "png" });
}

// A plain background so the frames read like a clip without showing anyone.
const bg = join(work, "bg.png");
await run("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", "gradients=s=1080x1920:c0=0x3a4a5c:c1=0x8a7a66:x0=0:y0=0:x1=1080:y1=1920:nb_colors=2", "-frames:v", "1", bg]);

const placements: readonly CaptionPlacement[] = process.env.PROOF_PLACEMENTS ? (process.env.PROOF_PLACEMENTS.split(",") as CaptionPlacement[]) : CAPTION_PLACEMENTS;
const rows: unknown[] = [];
for (const logo of logos) {
  const real = await dataUrl(logo.real);
  const mag = await dataUrl(logo.magenta);
  for (const placement of placements)
    for (const style of STYLES)
      for (const size of LOGO_SIZES)
        for (const position of LOGO_POSITIONS) {
          const key = `${style}-${position}-${size}${placement === "center" ? "" : `-${placement}`}`;
          const base = { style, position, size, placement };
          const lowerThird = style === "OnAir";
          if (logo.frames) {
            const layer = join(work, `${key}-layer.png`);
            await still(style, props({ ...base, logo: real, parts: { title: true, captions: true, lowerThird }, scrims: true }), layer);
            await run("ffmpeg", ["-y", "-v", "error", "-i", bg, "-i", layer, "-filter_complex", "overlay=0:0", "-frames:v", "1", join(framesDir, `${key}.png`)]);
          }
          const m = (name: string) => join(work, `${logo.name}-${key}-${name}.png`);
          await still(style, props({ ...base, logo: mag, parts: { title: true } }), m("title"));
          await still(style, props({ ...base, logo: mag, parts: { captions: true } }), m("captions"));
          const t = await boxes(m("title"), 1175); // the scripture tag (on in every render) sits below 1175
          const c = await boxes(m("captions"), 1175);
          let lt: Box | null = null;
          let ltLogo: Box | null = null;
          if (lowerThird) {
            await still(style, props({ ...base, logo: mag, parts: { lowerThird: true } }), m("lowerthird"));
            const l = await boxes(m("lowerthird"), 1175);
            lt = l.above;
            ltLogo = l.logo;
          }
          // The logo as the frame draws it: with On air's lower third it sits higher (rule 5), so its box comes from the
          // pass that has the lower third on. Title, captions and tag don't move with the lower third.
          const logoBox = lowerThird ? ltLogo : t.logo;
          const expected = logoLayout({ position, size, aspect: logoBox ? (logoBox.right - logoBox.left) / (logoBox.bottom - logoBox.top) : 1, placement, hasTag: true, hasLowerThird: lowerThird, style });
          const tb = titleBox(placement);
          const titleCentre = t.above ? (t.above.left + t.above.right) / 2 : null;
          const row = {
            logo: logo.name,
            style,
            placement,
            position,
            size,
            logoBox,
            logoSize: logoBox ? { width: logoBox.right - logoBox.left, height: logoBox.bottom - logoBox.top } : null,
            expectedLogoBox: expected.logo,
            title: t.above,
            captions: c.above,
            tag: c.below,
            lowerThird: lt,
            checks: {
              logoTitleOverlap: overlap(logoBox, t.above),
              /** Rows shared by the logo and the title: 0 means they never sit side by side. */
              sharedRowsWithTitle: logoBox && t.above ? Math.max(0, Math.min(logoBox.bottom, t.above.bottom) - Math.max(logoBox.top, t.above.top)) : 0,
              titleCentreOffset: titleCentre == null ? null : titleCentre - (tb.left + tb.right) / 2,
              titleCentreOffsetFromFrame: titleCentre == null ? null : titleCentre - 540,
              logoCaptionsOverlap: overlap(logoBox, c.above),
              logoTagOverlap: overlap(logoBox, c.below),
              logoLowerThirdOverlap: overlap(logoBox, lt),
              gapToTitle: gapBetween(logoBox, t.above),
              gapToCaptions: gapBetween(logoBox, c.above),
              gapToLowerThird: gapBetween(logoBox, lt),
              logoRight: logoBox?.right ?? null,
              clearOfButtonColumn: position === "bottomRight" ? (logoBox?.right ?? 0) <= 880 : null,
              insideSafeZone: logoBox ? logoBox.left >= 65 && logoBox.top >= 270 && logoBox.bottom <= 1248 && logoBox.right <= (placement === "center" ? 1015 : 880) : null,
            },
          };
          rows.push(row);
          console.log(`${logo.name.padEnd(9)} ${key.padEnd(44)} logo ${JSON.stringify(row.logoSize)} title-offset ${row.checks.titleCentreOffset?.toFixed(1)} overlaps t/c/tag/lt ${+row.checks.logoTitleOverlap}${+row.checks.logoCaptionsOverlap}${+row.checks.logoTagOverlap}${+row.checks.logoLowerThirdOverlap}`);
        }
}
await writeFile(join(outDir, "measurements.json"), JSON.stringify(rows, null, 2));

// Contact sheet (HTML, labelled; screenshot it for contact-sheet.png): per style, rows = sizes, columns = positions,
// centred placement, the church logo.
const cell = (style: string, position: string, size: string) =>
  `<figure><img src="frames/${style}-${position}-${size}.png"><figcaption>${style} · ${position} · ${size}</figcaption></figure>`;
const html = `<!DOCTYPE html><meta charset="utf-8"><title>Logo position x size</title>
<style>body{margin:0;padding:16px;background:#111;color:#eee;font:14px system-ui}h2{margin:12px 0 8px;font-size:18px}
.grid{display:grid;grid-template-columns:repeat(5,216px);gap:10px}figure{margin:0}img{width:216px;height:384px;display:block;border-radius:6px}
figcaption{margin-top:4px;font-size:12px;color:#bbb}</style>
${STYLES.map((style) => `<h2>${style}: title on, scripture tag on${style === "OnAir" ? ", lower third on" : ""}</h2><div class="grid">${LOGO_SIZES.flatMap((size) => LOGO_POSITIONS.map((p) => cell(style, p, size))).join("")}</div>`).join("")}`;
await writeFile(join(outDir, "contact-sheet.html"), html);
console.log(`wrote ${rows.length} measurements and ${join(outDir, "contact-sheet.html")}`);
