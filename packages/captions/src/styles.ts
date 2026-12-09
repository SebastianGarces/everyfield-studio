import type { CaptionReveal } from "./timing.ts";
import type { CaptionStyleId, CaptionStyleProps } from "./types.ts";

/**
 * Per-style facts the API and tests need without React. The drawing lives in src/remotion/styles/<Id>.tsx.
 * Brand colour 1 replaces every default below except `accent`, which colour 2 replaces (see brand.ts).
 */
export interface CaptionStyleInfo {
  label: string;
  reveal: CaptionReveal;
  /** Top title shown when `showTitle` is omitted (spec: Karaoke + banner, On air, Clean, Glow on; Captions only, Pop, Bold off). */
  titleByDefault: boolean;
  /** How the spoken word is marked: a coloured box, coloured text over an outline, or not at all. */
  spoken: "box" | "text" | "none";
  colors: { titleBox: string; spoken: string; nameBlock: string; scripture: string; accent: string };
}

const DARK_CARD = "#140e2a";

export const CAPTION_STYLES: Record<CaptionStyleId, CaptionStyleInfo> = {
  CaptionsOnly: { label: "Captions only", reveal: "whole", titleByDefault: false, spoken: "text", colors: { titleBox: DARK_CARD, spoken: "#ffd43b", nameBlock: "#6a2bd9", scripture: DARK_CARD, accent: "#ffd43b" } },
  KaraokeBanner: { label: "Karaoke + banner", reveal: "whole", titleByDefault: true, spoken: "box", colors: { titleBox: "#d63a7d", spoken: "#ffd43b", nameBlock: "#6a2bd9", scripture: DARK_CARD, accent: "#ffd43b" } },
  Bold: { label: "Bold all-caps", reveal: "reveal", titleByDefault: false, spoken: "text", colors: { titleBox: "#ffe14d", spoken: "#b6ff3b", nameBlock: "#111111", scripture: "#ffe14d", accent: "#111111" } },
  Pop: { label: "Pop, word by word", reveal: "single", titleByDefault: false, spoken: "none", colors: { titleBox: "#ffffff", spoken: "#6b2bd9", nameBlock: "#6b2bd9", scripture: "#ffffff", accent: "#6b2bd9" } },
  Clean: { label: "Clean", reveal: "reveal", titleByDefault: true, spoken: "none", colors: { titleBox: "#0a0816", spoken: "#ffd43b", nameBlock: "#0a0816", scripture: "#ffd43b", accent: "#ffd43b" } },
  OnAir: { label: "On air", reveal: "whole", titleByDefault: true, spoken: "text", colors: { titleBox: DARK_CARD, spoken: "#ffd43b", nameBlock: "#6a2bd9", scripture: DARK_CARD, accent: "#ffd43b" } },
  Glow: { label: "Glow", reveal: "whole", titleByDefault: true, spoken: "text", colors: { titleBox: DARK_CARD, spoken: "#ffd23f", nameBlock: DARK_CARD, scripture: DARK_CARD, accent: "#ffc94d" } },
};

/** On air's lower third is up from `from` to `to` (seconds). OnAir.tsx draws it; motion.ts keys its frames. */
export const LOWER_THIRD_SECONDS = { from: 0.3, to: 6.5 } as const;

/** Whether a style draws its top title for these props. */
export function titleShown(id: CaptionStyleId, p: { title?: string; showTitle?: boolean }): boolean {
  if (!p.title?.trim()) return false;
  return p.showTitle ?? CAPTION_STYLES[id].titleByDefault;
}

/**
 * Whether a style would draw anything at all: caption lines, a shown title, scripture, a logo, or On air's lower
 * third. When not, the renderer skips the layer (the cut needs no overlay).
 */
export function drawsAnything(id: CaptionStyleId, p: CaptionStyleProps): boolean {
  return (
    p.lines.some((l) => l.text.trim()) ||
    titleShown(id, p) ||
    Boolean(p.scripture?.reference.trim()) ||
    Boolean(p.brand?.logo?.trim()) ||
    (id === "OnAir" && Boolean(p.speaker?.trim() || p.brand?.name?.trim()))
  );
}

/**
 * The default look (Sebastian, Dec 8, 2026; spec locked): Captions only, the On air captions alone, white sentence
 * case with the spoken word in the main brand colour (yellow without a brand). No top title, no lower third, no
 * scripture. Used when the Remotion renderer is on and no style was chosen.
 */
export const DEFAULT_CAPTION_STYLE: CaptionStyleId = "CaptionsOnly";

/**
 * The style and prop overrides for a clip: the chosen style as is, or the default look when none was chosen, with
 * its title and scripture forced off whatever else is passed in.
 */
export function resolveCaptionLook(chosen: CaptionStyleId | null | undefined): { style: CaptionStyleId; overrides: { showTitle?: false; scripture?: undefined } } {
  if (chosen) return { style: chosen, overrides: {} };
  return { style: DEFAULT_CAPTION_STYLE, overrides: { showTitle: false, scripture: undefined } };
}
