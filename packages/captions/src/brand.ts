import { CAPTION_STYLES } from "./styles.ts";
import type { Brand, CaptionStyleId } from "./types.ts";

/**
 * Brand colours and the automatic contrast fix (spec criterion 7). Studio never blocks a colour: it switches the
 * text to white or dark, darkens a panel, or lightens a colour drawn over its outline, and says so in one plain line.
 */

/** WCAG minimum for normal text; used for all text here (titles are large, but captions over video need margin). */
export const MIN_CONTRAST = 4.5;
export const DARK_TEXT = "#111111";
export const LIGHT_TEXT = "#ffffff";

type Rgb = [number, number, number];

export function parseHex(color: string): Rgb | null {
  const m = color.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!m) return null;
  const hex = m[1]!.length === 3 ? [...m[1]!].map((c) => c + c).join("") : m[1]!;
  return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
}

const toHex = (c: Rgb) => `#${c.map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, "0")).join("")}`;

function luminance(c: Rgb): number {
  const [r, g, b] = c.map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio between two hex colours (1 to 21). */
export function contrastRatio(a: string, b: string): number {
  const la = luminance(parseHex(a)!);
  const lb = luminance(parseHex(b)!);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** Mix `color` toward `target` by t (0..1). */
export function mix(color: string, target: string, t: number): string {
  const a = parseHex(color)!;
  const b = parseHex(target)!;
  return toHex([0, 1, 2].map((i) => a[i]! + (b[i]! - a[i]!) * t) as Rgb);
}

/** White or dark text, whichever has more contrast on `background`. */
export function readableOn(background: string): string {
  return contrastRatio(LIGHT_TEXT, background) >= contrastRatio(DARK_TEXT, background) ? LIGHT_TEXT : DARK_TEXT;
}

/** Text on a coloured panel. */
export interface Panel {
  background: string;
  text: string;
}

/**
 * A panel whose text reads at MIN_CONTRAST: white or dark text, and if neither is enough (mid-tones), the panel is
 * darkened step by step until white text passes. `changed` says whether the panel colour had to move.
 */
export function fixPanel(background: string): Panel & { changed: boolean } {
  const text = readableOn(background);
  if (contrastRatio(text, background) >= MIN_CONTRAST) return { background, text, changed: false };
  for (let t = 0.05; t <= 1; t += 0.05) {
    const bg = mix(background, "#000000", t);
    if (contrastRatio(LIGHT_TEXT, bg) >= MIN_CONTRAST) return { background: bg, text: LIGHT_TEXT, changed: true };
  }
  return { background: "#000000", text: LIGHT_TEXT, changed: true };
}

/**
 * A colour drawn as text over a dark outline or halo (Bold, Glow, On air spoken word): lightened until it reads at
 * MIN_CONTRAST against black. `changed` says whether it had to move.
 */
export function fixOutlinedText(color: string): { color: string; changed: boolean } {
  if (contrastRatio(color, "#000000") >= MIN_CONTRAST) return { color, changed: false };
  for (let t = 0.05; t <= 1; t += 0.05) {
    const c = mix(color, "#ffffff", t);
    if (contrastRatio(c, "#000000") >= MIN_CONTRAST) return { color: c, changed: true };
  }
  return { color: "#ffffff", changed: true };
}

/** RGB distance from white (0..441): how far a colour stands apart from the white caption words. */
export function distanceFromWhite(color: string): number {
  const [r, g, b] = parseHex(color)!;
  return Math.hypot(255 - r, 255 - g, 255 - b);
}

/**
 * Whether a colour has a hue of its own (so it can be deepened or lightened and stay "the brand colour"), rather than
 * being white, grey or black: some chroma (max - min channel) and HSL saturation. Pale pastels count; cream and
 * off-whites do not.
 */
export function hasHue(color: string): boolean {
  const [r, g, b] = parseHex(color)!.map((v) => v / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const sat = max === min ? 0 : (max - min) / (1 - Math.abs(2 * l - 1));
  return (max - min) * 255 >= 16 && sat >= 0.25;
}
/** How far from white the spoken word must be to stand apart from the white words around it. */
export const MIN_WHITE_DISTANCE = 120;

/**
 * The spoken word drawn as coloured text next to white words, over a black outline (Captions only, On air, Bold,
 * Glow). It must read against the outline (MIN_CONTRAST vs black) AND stand apart from the white words
 * (MIN_WHITE_DISTANCE). A greyish colour (near-white, grey, near-black) cannot do both and still look like a colour:
 * it uses `fallback` (the style's default). Otherwise it is lightened or deepened, keeping its hue, until both hold.
 */
export function fixSpokenText(color: string, fallback: string): { color: string; changed: boolean; reason?: "tooLight" | "tooDark" | "grey" } {
  const ok = (c: string) => contrastRatio(c, "#000000") >= MIN_CONTRAST && distanceFromWhite(c) >= MIN_WHITE_DISTANCE;
  if (ok(color)) return { color, changed: false };
  if (!hasHue(color)) return { color: fallback, changed: true, reason: "grey" };
  const tooLight = distanceFromWhite(color) < MIN_WHITE_DISTANCE;
  for (let t = 0.05; t <= 1; t += 0.05) {
    const c = mix(color, tooLight ? "#000000" : "#ffffff", t);
    if (ok(c)) return { color: c, changed: true, reason: tooLight ? "tooLight" : "tooDark" };
  }
  return { color: fallback, changed: true, reason: "grey" };
}

export interface ResolvedColors {
  /** Title banners, boxes and cards. */
  titleBox: Panel;
  /** The box behind the spoken word (Karaoke styles). */
  spokenBox: Panel;
  /** The spoken word as coloured text over an outline (Bold, Glow, On air). */
  spokenText: string;
  /** On air name block. */
  nameBlock: Panel;
  /** Scripture tag and card. */
  scripture: Panel;
  /** Small accents (line under a title, kicker, scripture reference), readable on the title box. */
  accent: string;
  /** The reference line on the scripture card. */
  scriptureAccent: string;
  /** Plain lines for the pastor, one per fix. */
  notes: string[];
}

/** Valid brand colours (hex), at most 3. Anything else is dropped. */
export function brandColors(brand?: Brand): string[] {
  return (brand?.colors ?? []).filter((c) => parseHex(c)).slice(0, 3);
}

/**
 * The colours a style draws with: brand colour 1 for every "main" element (or the style's defaults), colour 2 (else
 * 1) for accents, each made readable.
 */
export function resolveColors(id: CaptionStyleId, brand?: Brand): ResolvedColors {
  const info = CAPTION_STYLES[id];
  const [c1, c2] = brandColors(brand);
  const d = info.colors;
  const notes: string[] = [];
  const panel = (bg: string, what: string) => {
    const p = fixPanel(bg);
    if (p.changed && c1) notes.push(`We darkened the panel behind your ${what} so it stays readable.`);
    return { background: p.background, text: p.text };
  };
  const titleBox = panel(c1 ?? d.titleBox, "title");
  const spokenBox = panel(c1 ?? d.spoken, "spoken word");
  const spoken = c1 ? fixSpokenText(c1, d.spoken) : { color: d.spoken, changed: false as const, reason: undefined };
  if (spoken.changed && info.spoken === "text") {
    notes.push(
      spoken.reason === "grey"
        ? "Your brand color is too close to white, grey or black to stand out on the spoken word, so it uses the style's yellow."
        : spoken.reason === "tooLight"
          ? "We deepened your brand color on the spoken word so it stands out from the white words around it."
          : "We lightened your brand color on the spoken word so it stands out from its outline.",
    );
  }
  const nameBlock = panel(c1 ?? d.nameBlock, "speaker name");
  const scripture = panel(c1 ?? d.scripture, "scripture");
  // Accents sit on the title box: keep them readable there, else fall back to the box's text colour.
  const accentWanted = c2 ?? c1 ?? d.accent;
  const accent = contrastRatio(accentWanted, titleBox.background) >= 3 ? accentWanted : titleBox.text;
  const scriptureAccent = contrastRatio(accentWanted, scripture.background) >= 3 ? accentWanted : scripture.text;
  return { titleBox, spokenBox, spokenText: spoken.color, nameBlock, scripture, accent, scriptureAccent, notes: [...new Set(notes)] };
}
