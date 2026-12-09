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
// ── OKLCH (perceptual lightness, chroma, hue), so a colour can be lightened without losing its hue ──

const toLinear = (v: number) => {
  const s = v / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const fromLinear = (v: number) => 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);

export interface Oklch {
  l: number;
  c: number;
  /** Degrees, 0..360. */
  h: number;
}

export function toOklch(color: string): Oklch {
  const [r, g, b] = parseHex(color)!.map(toLinear) as Rgb;
  const l_ = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m_ = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s_ = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_;
  const A = 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_;
  const B = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_;
  return { l: L, c: Math.hypot(A, B), h: ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360 };
}

/** The sRGB colour for `o`, or null when it is outside sRGB. */
function fromOklch(o: Oklch): string | null {
  const A = o.c * Math.cos((o.h * Math.PI) / 180);
  const B = o.c * Math.sin((o.h * Math.PI) / 180);
  const l = (o.l + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (o.l - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (o.l - 0.0894841775 * A - 1.291485548 * B) ** 3;
  const lin = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
  if (lin.some((v) => v < -1e-4 || v > 1 + 1e-4)) return null;
  return toHex(lin.map((v) => fromLinear(Math.min(1, Math.max(0, v)))) as Rgb);
}

/** `o` with its chroma lowered (hue and lightness kept) until it is inside sRGB. */
function inGamut(o: Oklch): string {
  for (let c = o.c; c > 0; c -= 0.004) {
    const hex = fromOklch({ ...o, c });
    if (hex) return hex;
  }
  return fromOklch({ ...o, c: 0 }) ?? "#ffffff";
}

/** Below this OKLCH chroma a dark colour has no hue to keep: black and greys. */
export const MIN_HUE_CHROMA = 0.01;
/**
 * The least chroma a lightened colour gets, so a dark navy comes out clearly blue rather than grey (owner, Dec 9:
 * "highlight is gray, color I have is blue"). Lowered only where sRGB can't hold it at that lightness and hue.
 */
export const LIGHTENED_CHROMA = 0.13;

/**
 * Whether a colour reads as black on video: dark (OKLCH lightness under 0.35) with little chroma (under 0.08). A box in
 * it would look black, not like the brand colour; #1a1c25 (l 0.23, c 0.02) does, #1b2a6b (l 0.30, c 0.10) doesn't.
 */
export const looksBlack = (color: string) => {
  const o = toOklch(color);
  return o.l < 0.35 && o.c < 0.08;
};

/** How far from white the spoken word must be to stand apart from the white words around it. */
export const MIN_WHITE_DISTANCE = 120;

/**
 * The spoken word drawn as coloured text next to white words, over a black outline (Captions only, On air, Bold,
 * Glow). It must read against the outline (MIN_CONTRAST vs black) AND stand apart from the white words
 * (MIN_WHITE_DISTANCE).
 *  - Too dark: lightened in OKLCH, keeping its hue and raising its chroma to at least LIGHTENED_CHROMA, so a near-black
 *    navy becomes a clear blue, never grey. Only black and true greys (no hue) use `fallback` (the style's default).
 *  - Too pale: deepened toward black (keeping its hue), or `fallback` for white and off-whites.
 */
export function fixSpokenText(color: string, fallback: string): { color: string; changed: boolean; reason?: "tooLight" | "tooDark" | "grey" } {
  const ok = (c: string) => contrastRatio(c, "#000000") >= MIN_CONTRAST && distanceFromWhite(c) >= MIN_WHITE_DISTANCE;
  if (ok(color)) return { color, changed: false };
  const tooLight = distanceFromWhite(color) < MIN_WHITE_DISTANCE;
  if (tooLight) {
    if (!hasHue(color)) return { color: fallback, changed: true, reason: "grey" };
    for (let t = 0.05; t <= 1; t += 0.05) {
      const c = mix(color, "#000000", t);
      if (ok(c)) return { color: c, changed: true, reason: "tooLight" };
    }
    return { color: fallback, changed: true, reason: "grey" };
  }
  const o = toOklch(color);
  if (o.c < MIN_HUE_CHROMA) return { color: fallback, changed: true, reason: "grey" };
  const chroma = Math.max(o.c, LIGHTENED_CHROMA);
  for (let l = Math.max(o.l, 0.4); l <= 0.96; l += 0.01) {
    const c = inGamut({ l, c: chroma, h: o.h });
    if (ok(c)) return { color: c, changed: true, reason: "tooDark" };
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
  // The spoken word's highlight: its own colour when picked, else the main colour, else the style's.
  const hl = brand?.highlight && parseHex(brand.highlight) ? brand.highlight : c1;
  // The box behind the spoken word (Karaoke) gets the same lift as the text when the colour would read as black: a
  // dark, nearly hueless colour (his navy #1a1c25) becomes the same blue the text styles draw, then white or dark text
  // is picked for it as for any panel.
  const spokenBox = panel(hl && looksBlack(hl) ? fixSpokenText(hl, d.spoken).color : (hl ?? d.spoken), "spoken word");
  const spoken = hl ? fixSpokenText(hl, d.spoken) : { color: d.spoken, changed: false as const, reason: undefined };
  if (spoken.changed && info.spoken === "text") {
    notes.push(
      spoken.reason === "grey"
        ? "Your highlight color is too close to white, grey or black to stand out on the spoken word, so it uses the style's yellow."
        : spoken.reason === "tooLight"
          ? "We deepened your highlight color on the spoken word, same hue, so it stands out from the white words around it."
          : "We lightened your highlight color on the spoken word, same hue, so it stands out from its outline.",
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
