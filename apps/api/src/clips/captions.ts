import { Resvg } from "@resvg/resvg-js";
import { CAPTION_STRIP, type CaptionLine, REEL_ASPECT } from "@studio/shared";

export { CAPTION_STRIP, captionLines, displayText } from "@studio/shared";

/**
 * Burned-in captions. Words become short on-screen lines (a few words each, the way Reels captions read);
 * each line is drawn to a transparent PNG and ffmpeg overlays them in time. Drawing here rather than with
 * ffmpeg's `subtitles`/`drawtext` keeps captions working on ffmpeg builds without libass or freetype
 * (Homebrew's default build has neither).
 */


const FONT_CANDIDATES = [
  "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
  "/Library/Fonts/Arial Bold.ttf",
  "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
  "/usr/share/fonts/TTF/DejaVuSans-Bold.ttf",
];

/** A bold font file for captions: `STUDIO_CAPTION_FONT`, else a system font. */
export async function captionFont(env: Record<string, string | undefined> = process.env): Promise<string> {
  const options = env.STUDIO_CAPTION_FONT ? [env.STUDIO_CAPTION_FONT] : FONT_CANDIDATES;
  for (const path of options) if (await Bun.file(path).exists()) return path;
  throw new Error(`No caption font found (tried ${options.join(", ")}). Set STUDIO_CAPTION_FONT to a bold .ttf file.`);
}

const escapeSvg = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * The strip, with words past the first `shown` laid out but not drawn, so a line keeps its place and size as its
 * words appear one by one.
 */
function stripSvg(lines: string[], fontSize: number, shown = Infinity): string {
  const { width, height } = CAPTION_STRIP;
  const lineHeight = fontSize * 1.12;
  const firstBaseline = height / 2 - ((lines.length - 1) * lineHeight) / 2 + fontSize * 0.36;
  let n = 0;
  const text = lines
    .map((l, i) => {
      const words = l
        .split(" ")
        .map((w, k) => `<tspan${n++ < shown ? "" : ' fill-opacity="0" stroke-opacity="0"'}>${k ? " " : ""}${escapeSvg(w)}</tspan>`)
        .join("");
      return (
        `<text x="${width / 2}" y="${(firstBaseline + i * lineHeight).toFixed(1)}" text-anchor="middle" font-family="Caption" font-weight="700" ` +
        `font-size="${fontSize}" fill="#ffffff" stroke="#000000" stroke-width="${Math.round(fontSize * 0.16)}" stroke-linejoin="round" paint-order="stroke">${words}</text>`
      );
    })
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${text}</svg>`;
}

const MAX_TEXT_WIDTH = CAPTION_STRIP.width - 120;

/**
 * One caption as a transparent PNG strip, with its first `shown` words drawn (all by default). Long text drops to
 * two lines, then shrinks until it fits; the layout is chosen from the whole text, so every reveal step matches.
 */
export function renderCaptionPng(text: string, fontPath: string, shown = Infinity): Uint8Array {
  const opts = { font: { fontFiles: [fontPath], loadSystemFonts: false, defaultFontFamily: "Caption" } };
  const words = text.split(" ");
  const layouts: string[][] = [[text]];
  if (words.length > 1) {
    const mid = Math.ceil(words.length / 2);
    layouts.push([words.slice(0, mid).join(" "), words.slice(mid).join(" ")]);
  }
  for (const size of [92, 80, 68, 56]) {
    for (const lines of layouts) {
      const box = new Resvg(stripSvg(lines, size), opts).getBBox();
      if (!box || box.width <= MAX_TEXT_WIDTH) return new Resvg(stripSvg(lines, size, shown), opts).render().asPng();
    }
  }
  return new Resvg(stripSvg(layouts.at(-1)!, 48, shown), opts).render().asPng();
}

/** One image on screen: a caption line with its first `shown` words, from `startSeconds` to `endSeconds`. */
export interface CaptionState {
  text: string;
  shown: number;
  startSeconds: number;
  endSeconds: number;
}

/**
 * What the strip shows, in order: each line grows a word at a time, each word appearing when it is spoken. A line
 * without word timings (made before they were kept, or edited to a different word count) shows whole, as before.
 */
export function captionStates(lines: CaptionLine[]): CaptionState[] {
  return lines.flatMap((l) => {
    const count = l.text.split(" ").length;
    if (!l.words || l.words.length !== count) return [{ text: l.text, shown: count, startSeconds: l.startSeconds, endSeconds: l.endSeconds }];
    const starts = l.words.map((w, k) => (k === 0 ? l.startSeconds : Math.min(Math.max(w, l.startSeconds), l.endSeconds)));
    return starts
      .map((start, k) => ({ text: l.text, shown: k + 1, startSeconds: start, endSeconds: starts[k + 1] ?? l.endSeconds }))
      .filter((st) => st.endSeconds - st.startSeconds > 0.001 || st.shown === count);
  });
}

export function blankStripPng(): Uint8Array {
  const { width, height } = CAPTION_STRIP;
  return new Resvg(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"></svg>`).render().asPng();
}

/**
 * An ffconcat list that shows each caption PNG for its time and a blank strip between them. Overlaid on the
 * clip it is one input and one overlay, however many captions there are.
 */
export function captionConcatList<T extends { startSeconds: number; endSeconds: number }>(lines: T[], files: string[], blank: string, durationSeconds: number): string {
  const out = ["ffconcat version 1.0"];
  let t = 0;
  const push = (file: string, d: number) => {
    if (d <= 0.001) return;
    out.push(`file '${file.replace(/'/g, "'\\''")}'`, `duration ${d.toFixed(3)}`);
    t += d;
  };
  lines.forEach((l, i) => {
    const start = Math.max(l.startSeconds, t);
    push(blank, start - t);
    push(files[i]!, Math.min(l.endSeconds, durationSeconds) - t);
  });
  push(blank, durationSeconds - t);
  // The concat demuxer ignores the last entry's duration unless the file is listed again.
  out.push(`file '${blank.replace(/'/g, "'\\''")}'`);
  return `${out.join("\n")}\n`;
}

const round = (n: number) => Math.round(n * 1000) / 1000;
