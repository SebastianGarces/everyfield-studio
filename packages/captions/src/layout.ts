/**
 * Where things may go on the 1080x1920 frame. Data, not CSS, so tests can check every style against it.
 *
 * SAFE_ZONE is the strictest of (caption styles and branding spec, criterion 8):
 *  - Meta (Reels): keep 14% of the top (269 px) and 35% of the bottom (672 px, so above y = 1248) free of text and
 *    logos, and 6% (65 px) of each side.
 *  - The Reels/Shorts action buttons on the right: Reels ~x 880..970, Shorts organic ~178 px from the right.
 *    Everything stays left of x = 880.
 * Nothing a style draws (captions, title, logo, lower third, scripture) may leave this box. Soft scrims are not text
 * and may.
 */
export const FRAME = { width: 1080, height: 1920 } as const;

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export const SAFE_ZONE: Box = { left: 65, top: 270, right: 880, bottom: 1248 };

/** The regions styles lay out in, all inside SAFE_ZONE with a small margin. */
export const REGIONS = {
  /** Logo: top-left corner. */
  logo: { left: 72, top: 278, right: 72 + 150, bottom: 278 + 90 },
  /** Title block (and the scripture card under it). Starts right of the logo when there is one. */
  title: { left: 72, top: 278, right: 872, bottom: 860 },
  /** The On air lower third stacks up from here, left-aligned. */
  lowerLeft: { left: 72, top: 700, right: 872, bottom: 958 },
  /** Captions. */
  captions: { left: 72, top: 972, right: 872, bottom: 1238 },
  /**
   * The scripture corner tag: lower left, on the safe zone's bottom line. Used only with the tag on, when the
   * captions and the lower-left stack move up by TAG_ROOM (see `regionsFor`), so the tag never meets the captions.
   */
  tag: { left: 72, top: 1180, right: 872, bottom: 1238 },
} as const satisfies Record<string, Box>;

/** How far the captions and the lower-left stack move up to make room for the scripture tag under them. */
export const TAG_ROOM = 70;

const up = (b: Box, by: number): Box => ({ ...b, top: b.top - by, bottom: b.bottom - by });

/**
 * The regions for one clip. With the scripture tag on, the captions and lower-left stack sit TAG_ROOM higher for the
 * whole clip (not only while the tag shows), so nothing jumps when it fades in.
 */
export const regionsFor = (hasTag: boolean): { lowerLeft: Box; captions: Box; tag: Box } =>
  hasTag ? { lowerLeft: up(REGIONS.lowerLeft, TAG_ROOM), captions: up(REGIONS.captions, TAG_ROOM), tag: REGIONS.tag } : { lowerLeft: REGIONS.lowerLeft, captions: REGIONS.captions, tag: REGIONS.tag };

export const boxWidth = (b: Box) => b.right - b.left;
export const boxHeight = (b: Box) => b.bottom - b.top;
export const inside = (inner: Box, outer: Box) => inner.left >= outer.left && inner.top >= outer.top && inner.right <= outer.right && inner.bottom <= outer.bottom;

/** The title's left edge: right of the logo (plus a gap) when there is one. */
export const titleLeft = (hasLogo: boolean) => (hasLogo ? REGIONS.logo.right + 20 : REGIONS.title.left);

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
