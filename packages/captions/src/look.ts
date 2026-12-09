import { type BrandFontId, type CaptionLine, type CaptionPlacement, type CaptionStyleId, DEFAULT_CAPTION_PLACEMENT, HIGHLIGHT_MAIN, highlightHex, DEFAULT_LOGO_POSITION, DEFAULT_LOGO_SIZE, type LogoPosition, type LogoSize, type ScriptureDisplay } from "@studio/shared";
import { DEFAULT_CAPTION_STYLE } from "./styles.ts";
import type { CaptionStyleProps, Scripture } from "./types.ts";

/**
 * A clip's caption look from what Studio stores: the clip's own choices, the church's style and branding, and the
 * sermon's speaker. The render (reel-render) and the browser preview (the style picker, Settings > Branding) both
 * build their props here, so what the pastor previews is what the clip renders.
 */
export interface LookInputs {
  /** The clip's style; null on clips made before styles, which follow the church's. */
  clipStyle: CaptionStyleId | null;
  /** The clip's top-title setting; null keeps the style's default. Ignored while the clip follows the church. */
  clipShowTitle: boolean | null;
  /** The church's style (null: none picked yet, so Captions only) and its top-title setting. */
  churchStyle: CaptionStyleId | null;
  churchShowTitle: boolean | null;
  /** Centred or clear of the app buttons: the clip's (copied from the church's at Make clips), else the church's, else centred. */
  clipPlacement: CaptionPlacement | null;
  churchPlacement: CaptionPlacement | null;
  /**
   * The logo's position and size: the clip's (copied from the church's at Make clips), else the church's, else top
   * left and small. Like placement, a clip made before these existed has none.
   */
  clipLogo: { position: LogoPosition | null; size: LogoSize | null };
  churchLogo: { position: LogoPosition | null; size: LogoSize | null };
  /** The spoken word's highlight: the clip's (a role or a hex, copied at Make clips), else the church's, else "main". */
  clipHighlight: string | null;
  churchHighlight: string | null;
  scripture: { display: ScriptureDisplay; reference: string | null; text: string | null };
  lines: CaptionLine[];
  title: string;
  shortTitle: string | null;
  durationSeconds: number;
  /** The sermon's speaker override (never its preacher), then the church's speaker name. Both empty hides the On air name line. */
  sermonSpeaker: string | null;
  churchSpeaker: string | null;
  brand: { name: string; colors: string[]; font: BrandFontId | null; logo: string | null; logoOn: boolean };
}

export function captionLook(i: LookInputs): { style: CaptionStyleId; props: CaptionStyleProps } {
  const style = i.clipStyle ?? i.churchStyle ?? DEFAULT_CAPTION_STYLE;
  const showTitle = i.clipStyle ? i.clipShowTitle : i.churchShowTitle;
  const speaker = i.sermonSpeaker?.trim() || i.churchSpeaker?.trim() || undefined;
  const logo = i.brand.logoOn && i.brand.logo ? i.brand.logo : undefined;
  const pick = i.clipHighlight ?? i.churchHighlight ?? HIGHLIGHT_MAIN;
  // A role ("second") reads the church's colour now, so editing that colour moves the highlight with it.
  const highlight = highlightHex(pick, i.brand.colors);
  return {
    style,
    props: {
      lines: i.lines,
      title: i.title,
      shortTitle: i.shortTitle?.trim() || undefined,
      ...(showTitle == null ? {} : { showTitle }),
      speaker,
      brand: {
        name: i.brand.name,
        ...(i.brand.colors.length ? { colors: i.brand.colors } : {}),
        ...(i.brand.font ? { font: i.brand.font } : {}),
        ...(highlight ? { highlight } : {}),
        ...(logo
          ? {
              logo,
              logoPosition: i.clipLogo.position ?? i.churchLogo.position ?? DEFAULT_LOGO_POSITION,
              logoSize: i.clipLogo.size ?? i.churchLogo.size ?? DEFAULT_LOGO_SIZE,
            }
          : {}),
      },
      scripture: scriptureFor(i.scripture, i.durationSeconds),
      placement: i.clipPlacement ?? i.churchPlacement ?? DEFAULT_CAPTION_PLACEMENT,
    },
  };
}

/** When the scripture extra shows: from just after the clip starts; the card for 7 s, the tag until just before the end. */
export const SCRIPTURE_TIMING = { startSeconds: 0.8, cardSeconds: 7, endMarginSeconds: 0.4 } as const;

/** The scripture prop for a clip, or undefined when it is off or has no reference. */
export function scriptureFor(s: LookInputs["scripture"], durationSeconds: number): Scripture | undefined {
  const reference = s.reference?.trim();
  if (s.display === "off" || !reference) return undefined;
  const t = SCRIPTURE_TIMING;
  const last = Math.max(t.startSeconds + 0.5, durationSeconds - t.endMarginSeconds);
  return {
    reference,
    // The verse shows on the card only; the tag is the reference alone.
    ...(s.display === "card" && s.text?.trim() ? { text: s.text.trim() } : {}),
    display: s.display,
    startSeconds: t.startSeconds,
    endSeconds: s.display === "card" ? Math.min(last, t.startSeconds + t.cardSeconds) : last,
  };
}
