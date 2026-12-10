import { CAPTION_STYLE_IDS, type BrandFontId, type CaptionLine, type CaptionPlacement, type CaptionStyleId, type LogoPosition, type LogoSize } from "@studio/shared";

/**
 * The one interface every caption style plugs into. A style is a function of these props and the frame; it draws
 * only graphics (captions, title, logo, lower third, scripture) on a transparent 1080x1920 layer, and ffmpeg lays
 * that layer over the clip. Keep this small: new inputs go here only when every style can honour or ignore them.
 */
export interface CaptionStyleProps {
  /** Caption lines timed from the clip start, with each word's start (`clips.captions`, as reel-render uses them). */
  lines: CaptionLine[];
  /** Headline at the top. Omitted or blank: nothing is drawn there. */
  title?: string;
  /**
   * Used only when `title` cannot fit on 2 lines even at the style's smallest size. Supplied by the editor, or
   * later by an AI suggestion (`ShortTitleSource` in the API). A title is never cut with "…".
   */
  shortTitle?: string;
  /**
   * Top title on or off. Omitted: the style's default (`CAPTION_STYLES[id].titleByDefault`). For Karaoke + banner the
   * title is the banner: off gives plain Karaoke.
   */
  showTitle?: boolean;
  /** Church branding. Anything omitted falls back to the style's own look. */
  brand?: Brand;
  /** Who is speaking (church setting, per-sermon override). Omitted or blank: the name line is hidden. */
  speaker?: string;
  /** Optional scripture extra, on any style. Suggesting one is later work; for now it is only a prop. */
  scripture?: Scripture;
  /**
   * Captions and title centred on the frame (`center`, the default when omitted) or kept left of the Reels/Shorts
   * button column (`clearButtons`). The lower third and scripture tag stay lower left either way; the logo goes where
   * `brand.logoPosition` says (a top-right logo follows the placement's right edge).
   */
  placement?: CaptionPlacement;
}

export interface Brand {
  /** Church name, for the On air lower third. */
  name?: string;
  /**
   * 1 to 3 CSS hex colours. [0] main: banners, spoken-word box or colour, title boxes and cards, On air name block,
   * scripture tag and card. [1] second (optional, else [0]): small accents. [2] third: saved, unused on captions.
   */
  colors?: string[];
  /** Logo: an http(s) or `data:` URL, ideally a PNG with transparency. Slightly see-through. */
  logo?: string;
  /** Where the logo sits (default top left) and how big (default small); layout.ts `logoLayout` has the rules. */
  logoPosition?: LogoPosition;
  logoSize?: LogoSize;
  /**
   * The spoken word's highlight colour (hex): on the spoken word's text or box. Omitted: the main colour, `colors[0]`.
   * Made readable when drawn, keeping its hue (`fixSpokenText`).
   */
  highlight?: string;
  /** A font from the bundled list. Omitted: each style keeps its own font. */
  font?: BrandFontId;
}

// The ids are domain enums (the database stores them), defined once in @studio/shared.
export { BRAND_FONT_IDS, CAPTION_PLACEMENTS, CAPTION_STYLE_IDS, LOGO_POSITIONS, LOGO_SIZES } from "@studio/shared";
export type { BrandFontId, CaptionPlacement, CaptionStyleId, LogoPosition, LogoSize } from "@studio/shared";

export interface Scripture {
  /** "Matthew 1:21" */
  reference: string;
  /** The verse text, shown on the card (not on the tag). */
  text?: string;
  /** `tag`: a small pill, lower left. `card`: under the title at the top. */
  display: "tag" | "card";
  /** When it shows, in seconds from the clip start. */
  startSeconds: number;
  endSeconds: number;
}


export const isCaptionStyleId = (s: string): s is CaptionStyleId => (CAPTION_STYLE_IDS as readonly string[]).includes(s);

/** What the renderer passes to a style's composition: the style props plus the clip's frame geometry. */
export interface CaptionLayerProps extends CaptionStyleProps {
  /** Frames per second of the source (e.g. 30000/1001), so word frames land where ffmpeg puts the video frames. */
  fps: number;
  durationSeconds: number;
  /**
   * Draw these clip frames, in order: composition frame i draws clip frame frameMap[i], and the renderer renders frames
   * 0..frameMap.length-1 only. It sets this to the frames whose picture can change (`uniqueFrames`) and repeats each
   * one until the next.
   */
  frameMap?: number[];
  /** Check mode for tests: draw no scrims (the soft dark gradients), so only text, logo and boxes have alpha. */
  noScrims?: boolean;
  /**
   * Check mode for tests: every text outline (stroke) drawn transparent, nothing else changed, so a test can compare a
   * frame with its outline-free twin and find lines an outline draws inside letters.
   */
  noOutlines?: boolean;
}
