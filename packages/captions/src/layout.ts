import { type CaptionPlacement, type CaptionStyleId, DEFAULT_CAPTION_PLACEMENT, DEFAULT_LOGO_POSITION, DEFAULT_LOGO_SIZE, type LogoPosition, type LogoSize } from "@studio/shared";

/**
 * Where things may go on the 1080x1920 frame. Data, not CSS, so tests can check every style against it.
 *
 * SAFE_ZONE is the strictest of (caption styles and branding spec, criterion 8):
 *  - Meta (Reels): keep 14% of the top (269 px) and 35% of the bottom (672 px, so above y = 1248) free of text and
 *    logos, and 6% (65 px) of each side.
 *  - The Reels/Shorts action buttons on the right: Reels ~x 880..970, Shorts organic ~178 px from the right.
 *    Everything stays left of x = 880.
 * That is the `clearButtons` placement. The default, `center`, centres captions and title on the frame instead: it keeps
 * Meta's 6% on both sides (SAFE_ZONES.center), so a long line may run under the button column (owner call, Dec 9,
 * 2026: centred by default, the button room as a setting). Soft scrims are not text and may leave either box.
 */
export const FRAME = { width: 1080, height: 1920 } as const;

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export const SAFE_ZONE: Box = { left: 65, top: 270, right: 880, bottom: 1248 };

/** The box nothing a style draws may leave, per placement. Centred: symmetric about the frame's centre line. */
export const SAFE_ZONES: Record<CaptionPlacement, Box> = {
  clearButtons: SAFE_ZONE,
  center: { ...SAFE_ZONE, right: FRAME.width - SAFE_ZONE.left },
};

/** The right edge of text kept clear of the button column (a small margin inside SAFE_ZONE). */
const BUTTONS_RIGHT = 872;

/**
 * The regions styles lay out in, with a small margin inside the safe zone. Captions and title are the centred
 * placement's, symmetric about x = 540; `regionsFor` narrows them for `clearButtons`.
 */
export const REGIONS = {
  /** Title block (and the scripture card under it). Under a top logo (`logoLayout`), never beside it. */
  title: { left: 72, top: 278, right: FRAME.width - 72, bottom: 860 },
  /** The On air lower third stacks up from here, left-aligned. */
  lowerLeft: { left: 72, top: 700, right: BUTTONS_RIGHT, bottom: 958 },
  /** Captions. */
  captions: { left: 72, top: 972, right: FRAME.width - 72, bottom: 1238 },
  /**
   * The scripture corner tag: lower left, on the safe zone's bottom line. Used only with the tag on, when the
   * captions and the lower-left stack move up by TAG_ROOM (see `regionsFor`), so the tag never meets the captions.
   */
  tag: { left: 72, top: 1180, right: BUTTONS_RIGHT, bottom: 1238 },
} as const satisfies Record<string, Box>;

/** How far the captions and the lower-left stack move up to make room for the scripture tag under them. */
export const TAG_ROOM = 70;

const up = (b: Box, by: number): Box => ({ ...b, top: b.top - by, bottom: b.bottom - by });
const placed = (b: Box, placement: CaptionPlacement): Box => (placement === "clearButtons" ? { ...b, right: Math.min(b.right, BUTTONS_RIGHT) } : b);

/**
 * The regions for one clip. With the scripture tag on, the captions and lower-left stack sit TAG_ROOM higher for the
 * whole clip (not only while the tag shows), so nothing jumps when it fades in. `placement` sets the captions' width:
 * centred on the frame, or ending left of the button column.
 */
export const regionsFor = (hasTag: boolean, placement: CaptionPlacement = DEFAULT_CAPTION_PLACEMENT): { lowerLeft: Box; captions: Box; tag: Box } => {
  const captions = placed(REGIONS.captions, placement);
  return hasTag ? { lowerLeft: up(REGIONS.lowerLeft, TAG_ROOM), captions: up(captions, TAG_ROOM), tag: REGIONS.tag } : { lowerLeft: REGIONS.lowerLeft, captions, tag: REGIONS.tag };
};

export const boxWidth = (b: Box) => b.right - b.left;
export const boxHeight = (b: Box) => b.bottom - b.top;
export const inside = (inner: Box, outer: Box) => inner.left >= outer.left && inner.top >= outer.top && inner.right <= outer.right && inner.bottom <= outer.bottom;

/**
 * The title block's left and right edges. Centred: symmetric about x = 540 (Meta's 6% each side). Clear of the
 * buttons: from the left margin to the button column. The logo never takes width from the title: it sits above it or
 * at the bottom (`logoLayout`), so the title is centred the same with or without one.
 */
export function titleBox(placement: CaptionPlacement = DEFAULT_CAPTION_PLACEMENT): { left: number; right: number } {
  const left = REGIONS.title.left;
  return { left, right: placement === "center" ? FRAME.width - left : BUTTONS_RIGHT };
}

// ── The logo ──

/**
 * The most each logo size may take: a width and height cap, and the area it aims for. The logo is sized by area, so a
 * wide wordmark and a square crest look about as heavy as each other, then capped so neither runs too wide or tall.
 * Aspect ratio is always kept: the logo is drawn at exactly this rectangle, never stretched or clipped.
 */
export const LOGO_SIZE_BOXES: Record<LogoSize, { maxWidth: number; maxHeight: number; area: number }> = {
  small: { maxWidth: 220, maxHeight: 100, area: 11_000 },
  medium: { maxWidth: 300, maxHeight: 140, area: 20_000 },
  large: { maxWidth: 400, maxHeight: 190, area: 36_000 },
};

/** The space between a top logo and the title under it, and between a bottom logo and what it sits on. */
export const LOGO_GAP = 24;

/**
 * Room kept for On air's lower third (speaker name block over the church line, Poppins 46 and 30 with their padding:
 * about 158 px tall) when a bottom logo stacks over it. Kept for the whole clip, not only while it shows, so the logo
 * never jumps.
 */
export const LOWER_THIRD_SLOT = 160;

/**
 * The tallest a top title block gets: two lines at Bold's largest size (96 px x 1.08) with its padding and shadow.
 * A bottom logo never rises into it (rule 6 in `logoLayout`).
 */
export const TITLE_MAX_HEIGHT = 240;

/**
 * The tallest caption block each style draws (two rows at its largest size, with line height and row gap, plus a few
 * px for strokes, halos and shadows). Rows are centred in the caption region, so the block's top is where a bottom
 * logo may come down to.
 */
export const CAPTION_BLOCK_HEIGHT: Record<CaptionStyleId, number> = {
  CaptionsOnly: 180, // Poppins 70 x 1.2, 2 rows + 4
  OnAir: 180,
  KaraokeBanner: 192, // Montserrat 76 x 1.15, 2 rows + 6, the spoken-word box
  Bold: 262, // Anton 118 x 1.08, 2 rows
  Pop: 200, // one word, up to 170 x 1.1, and its 6 px drop shadow
  Clean: 176, // Inter 66 x 1.25, 2 rows + 4
  Glow: 186, // Poppins 72 x 1.2, 2 rows + 4, the halo
};
const TALLEST_CAPTIONS = Math.max(...Object.values(CAPTION_BLOCK_HEIGHT));

/** The top of the tallest caption block `style` can draw on a clip (rows centred in the caption region). */
export function captionTextTop(hasTag: boolean, placement: CaptionPlacement = DEFAULT_CAPTION_PLACEMENT, style?: CaptionStyleId): number {
  const r = regionsFor(hasTag, placement).captions;
  return Math.floor((r.top + r.bottom) / 2 - (style ? CAPTION_BLOCK_HEIGHT[style] : TALLEST_CAPTIONS) / 2);
}

/** Width and height a logo of `aspect` (width / height) is drawn at for `size`. */
export function logoRect(aspect: number, size: LogoSize = DEFAULT_LOGO_SIZE): { width: number; height: number } {
  const b = LOGO_SIZE_BOXES[size];
  const ar = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  let width = Math.sqrt(b.area * ar);
  let height = Math.sqrt(b.area / ar);
  const k = Math.min(1, b.maxWidth / width, b.maxHeight / height);
  width *= k;
  height *= k;
  return { width: Math.round(width), height: Math.round(height) };
}

export interface LogoLayoutInput {
  position?: LogoPosition;
  size?: LogoSize;
  /** The logo's width / height (its PNG's natural size). */
  aspect: number;
  placement?: CaptionPlacement;
  /** The scripture tag is on (the captions and lower-left stack sit TAG_ROOM higher). */
  hasTag: boolean;
  /** The style draws a lower third in the lower-left stack (On air, with a speaker or church name). */
  hasLowerThird: boolean;
  /** The style, for how tall its captions get (CAPTION_BLOCK_HEIGHT). Omitted: the tallest of any style. */
  style?: CaptionStyleId;
}

/**
 * Where the logo goes, and where the top block (title and scripture card) starts. The collision rules, in one place:
 *
 *  1. The logo never shares a row with the title. Top logos (left, centre, right) sit at the top of the safe zone and
 *     the title block starts LOGO_GAP under them, full width, so the title stays centred on its box. Bottom logos
 *     leave the title where it is without a logo.
 *  2. Top right: the right edge is the placement's own (x 1008 centred, mirroring top left; x 872 clear of the
 *     buttons). The Reels/Shorts button column is the lower right of the frame, so it never reaches a top logo.
 *  3. Bottom logos sit as low as is safe: LOGO_GAP above the tallest caption block the style draws (its rows are
 *     centred in the caption region, CAPTION_BLOCK_HEIGHT). Lower is not safe: the captions run down to the safe
 *     zone's bottom line, and Meta keeps the bottom 35% of the frame free of text and logos (the app's own caption,
 *     name and buttons go there). With the scripture tag on they rise with the captions; the tag stays under the
 *     captions, so bottom left never meets it.
 *  4. Bottom right keeps its right edge at x 872 whatever the placement: that is where the button column runs.
 *  5. With On air's lower third (lower left, over the captions), a bottom logo, on either side, sits above
 *     LOWER_THIRD_SLOT too, so a long speaker name never runs into it.
 *  6. A bottom logo never rises into the title's room (TITLE_MAX_HEIGHT under the top of the safe zone): where the
 *     stack is too tall for it (On air with the scripture tag and a Large logo), the logo shrinks to fit, keeping its
 *     shape.
 */
export function logoLayout(i: LogoLayoutInput): { logo: Box; titleTop: number } {
  const position = i.position ?? DEFAULT_LOGO_POSITION;
  const placement = i.placement ?? DEFAULT_CAPTION_PLACEMENT;
  const { width, height } = logoRect(i.aspect, i.size);
  const left = REGIONS.title.left;
  if (position.startsWith("top")) {
    const top = REGIONS.title.top;
    const right = titleBox(placement).right;
    const x = position === "topLeft" ? left : position === "topRight" ? right - width : Math.round(FRAME.width / 2 - width / 2);
    const logo = { left: x, top, right: x + width, bottom: top + height };
    return { logo, titleTop: logo.bottom + LOGO_GAP };
  }
  const r = regionsFor(i.hasTag, placement);
  const bottom = i.hasLowerThird ? r.lowerLeft.bottom - LOWER_THIRD_SLOT - LOGO_GAP : captionTextTop(i.hasTag, placement, i.style) - LOGO_GAP;
  const room = bottom - (REGIONS.title.top + TITLE_MAX_HEIGHT + LOGO_GAP);
  const k = Math.min(1, room / height);
  const w = Math.round(width * k);
  const h = Math.round(height * k);
  const x = position === "bottomLeft" ? left : BUTTONS_RIGHT - w;
  return { logo: { left: x, top: bottom - h, right: x + w, bottom }, titleTop: REGIONS.title.top };
}

export const overlaps = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/**
 * Lay out one caption line in rows that fit `maxWidth`: the largest size where it needs at most `maxLines` rows,
 * shrinking past `sizes` (down to 60% of the smallest) before giving up. Returns rows of word indices (0-based in
 * the line), so every frame of the line uses the same size and breaks while words appear or highlight.
 */
export function layoutCaption(
  words: string[],
  o: { sizes: number[]; maxWidth: number; maxLines: number; gap: number; padX?: number; measure: (word: string, fontSize: number) => number },
): { fontSize: number; rows: number[][] } {
  const min = o.sizes.at(-1)!;
  const ladder = [...o.sizes];
  for (let s = Math.floor(min * 0.92); s >= Math.round(min * 0.6); s = Math.floor(s * 0.92)) ladder.push(s);
  const pad = 2 * (o.padX ?? 0);
  const rowsAt = (size: number) => {
    const rows: number[][] = [];
    let row: number[] = [];
    let w = 0;
    words.forEach((word, i) => {
      const ww = o.measure(word, size) + pad;
      if (row.length && w + o.gap + ww > o.maxWidth) {
        rows.push(row);
        row = [];
        w = 0;
      }
      w += (row.length ? o.gap : 0) + ww;
      row.push(i);
    });
    if (row.length) rows.push(row);
    const fits = rows.every((r) => r.reduce((s, i, k) => s + o.measure(words[i]!, size) + pad + (k ? o.gap : 0), 0) <= o.maxWidth);
    return { rows, fits };
  };
  for (const fontSize of ladder) {
    const { rows, fits } = rowsAt(fontSize);
    if (fits && rows.length <= o.maxLines) return { fontSize, rows };
  }
  const fontSize = ladder.at(-1)!;
  return { fontSize, rows: rowsAt(fontSize).rows };
}
