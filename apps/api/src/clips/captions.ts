import { Resvg } from "@resvg/resvg-js";
import { type CaptionLine, REEL_ASPECT } from "@studio/shared";
import type { Word } from "./pick.ts";

/**
 * Burned-in captions. Words become short on-screen lines (a few words each, the way Reels captions read);
 * each line is drawn to a transparent PNG and ffmpeg overlays them in time. Drawing here rather than with
 * ffmpeg's `subtitles`/`drawtext` keeps captions working on ffmpeg builds without libass or freetype
 * (Homebrew's default build has neither).
 */

const MAX_WORDS = 4;
const MAX_CHARS = 18;
const BREAK_GAP_SECONDS = 0.45;
const MIN_ON_SCREEN = 0.6;

/** Group words into caption lines, timed from `clipStartSeconds`. Same rules as the proven PoC (`make_clips.py`). */
export function captionLines(words: Word[], clipStartSeconds: number, clipEndSeconds: number): CaptionLine[] {
  // A word must start inside the clip: the next sentence's first word can end within the tail padding.
  const inside = words.filter(
    (w) => w.startSeconds >= clipStartSeconds - 0.05 && w.startSeconds < clipEndSeconds && w.endSeconds <= clipEndSeconds + 0.3 && w.text.trim(),
  );
  const groups: Word[][] = [];
  let cur: Word[] = [];
  inside.forEach((w, i) => {
    cur.push(w);
    const text = cur.map((x) => x.text.trim()).join(" ");
    const next = inside[i + 1];
    if (cur.length >= MAX_WORDS || text.length >= MAX_CHARS || /[.,?!;:]$/.test(w.text.trim()) || !next || next.startSeconds - w.endSeconds > BREAK_GAP_SECONDS) {
      groups.push(cur);
      cur = [];
    }
  });
  const duration = clipEndSeconds - clipStartSeconds;
  return groups.map((g, i) => {
    const start = Math.max(0, g[0]!.startSeconds - clipStartSeconds);
    let end = g.at(-1)!.endSeconds - clipStartSeconds;
    const nextStart = groups[i + 1] ? groups[i + 1]![0]!.startSeconds - clipStartSeconds : duration;
    end = Math.min(Math.max(end, start + MIN_ON_SCREEN), nextStart, duration);
    return { startSeconds: round(start), endSeconds: round(end), text: displayText(g.map((w) => w.text.trim()).join(" ")) };
  });
}

/** Captions read in capitals; stray spaces go. */
export function displayText(text: string): string {
  return text.replace(/\s+/g, " ").trim().toUpperCase();
}

/** The strip captions are drawn on, and where it sits: lower third, clear of the pastor's face. */
export const CAPTION_STRIP = { width: REEL_ASPECT.width, height: 360, top: 1260 } as const;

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

function stripSvg(lines: string[], fontSize: number): string {
  const { width, height } = CAPTION_STRIP;
  const lineHeight = fontSize * 1.12;
  const firstBaseline = height / 2 - ((lines.length - 1) * lineHeight) / 2 + fontSize * 0.36;
  const text = lines
    .map(
      (l, i) =>
        `<text x="${width / 2}" y="${(firstBaseline + i * lineHeight).toFixed(1)}" text-anchor="middle" font-family="Caption" font-weight="700" ` +
        `font-size="${fontSize}" fill="#ffffff" stroke="#000000" stroke-width="${Math.round(fontSize * 0.16)}" stroke-linejoin="round" paint-order="stroke">${escapeSvg(l)}</text>`,
    )
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${text}</svg>`;
}

const MAX_TEXT_WIDTH = CAPTION_STRIP.width - 120;

/** One caption as a transparent PNG strip. Long text drops to two lines, then shrinks until it fits. */
export function renderCaptionPng(text: string, fontPath: string): Uint8Array {
  const opts = { font: { fontFiles: [fontPath], loadSystemFonts: false, defaultFontFamily: "Caption" } };
  const words = text.split(" ");
  const layouts: string[][] = [[text]];
  if (words.length > 1) {
    const mid = Math.ceil(words.length / 2);
    layouts.push([words.slice(0, mid).join(" "), words.slice(mid).join(" ")]);
  }
  for (const size of [92, 80, 68, 56]) {
    for (const lines of layouts) {
      const r = new Resvg(stripSvg(lines, size), opts);
      const box = r.getBBox();
      if (!box || box.width <= MAX_TEXT_WIDTH) return r.render().asPng();
    }
  }
  return new Resvg(stripSvg(layouts.at(-1)!, 48), opts).render().asPng();
}

export function blankStripPng(): Uint8Array {
  const { width, height } = CAPTION_STRIP;
  return new Resvg(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"></svg>`).render().asPng();
}

/**
 * An ffconcat list that shows each caption PNG for its time and a blank strip between them. Overlaid on the
 * clip it is one input and one overlay, however many captions there are.
 */
export function captionConcatList(lines: CaptionLine[], files: string[], blank: string, durationSeconds: number): string {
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
