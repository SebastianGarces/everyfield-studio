import { loadFont } from "@remotion/fonts";
import { staticFile } from "remotion";
import type { BrandFontId } from "../types.ts";

/**
 * Fonts are bundled in packages/captions/public/fonts (SIL OFL 1.1, licence files next to them) and served from the
 * Remotion bundle. Nothing is fetched from Google Fonts at render time. Latin subset (covers Latin-1 accents).
 */
export interface FontFace {
  family: string;
  /** Weights the bundled files cover (min, max); asking outside them is clamped, never faux-bolded. */
  weights: [number, number];
  style: "normal" | "italic";
}

export const FONTS: Record<BrandFontId, FontFace> = {
  Anton: { family: "Studio Anton", weights: [400, 400], style: "normal" },
  Inter: { family: "Studio Inter", weights: [100, 900], style: "normal" },
  Montserrat: { family: "Studio Montserrat", weights: [100, 900], style: "normal" },
  Playfair: { family: "Studio Playfair", weights: [300, 900], style: "italic" },
  Poppins: { family: "Studio Poppins", weights: [500, 800], style: "normal" },
};

const faces: Parameters<typeof loadFont>[0][] = [
  { family: FONTS.Anton.family, url: staticFile("fonts/anton-latin-400-normal.woff2"), weight: "400" },
  { family: FONTS.Inter.family, url: staticFile("fonts/inter-latin-wght-normal.woff2"), weight: "100 900" },
  { family: FONTS.Montserrat.family, url: staticFile("fonts/montserrat-latin-wght-normal.woff2"), weight: "100 900" },
  { family: FONTS.Playfair.family, url: staticFile("fonts/playfair-latin-wght-italic.woff2"), weight: "300 900", style: "italic" },
  ...(["500", "600", "700", "800"] as const).map((weight) => ({ family: FONTS.Poppins.family, url: staticFile(`fonts/poppins-latin-${weight}-normal.woff2`), weight })),
];

export const fontsReady: Promise<unknown> = Promise.all(faces.map((f) => loadFont(f)));

/** CSS for text in `font` at the nearest weight its files cover. */
export function fontCss(font: FontFace, weight: number): { fontFamily: string; fontWeight: number; fontStyle: "normal" | "italic" } {
  return { fontFamily: font.family, fontWeight: Math.min(font.weights[1], Math.max(font.weights[0], weight)), fontStyle: font.style };
}
