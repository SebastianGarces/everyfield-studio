/**
 * Title policy (PM call, Claire; the final policy is hers):
 *  1. The title wraps to at most 2 lines and is never cut with "…".
 *  2. Try the style's sizes, largest first; then keep shrinking, down to `FLOOR_RATIO` of the style's smallest size.
 *  3. Still too long: do the same with `shortTitle` (supplied by the editor, or later an AI suggestion).
 *  4. Neither fits: the shorter of the two keeps shrinking, down to `CLAMP_RATIO` of the smallest size, until it fits
 *     on 2 lines (`fit` "shrunk").
 *  5. Still too long: the first 2 lines at that smallest size, ending on a whole word, with no "…" (`fit` "clamped",
 *     so the caller can warn). A title never takes 3 or more lines; the full title stays in the post text.
 *
 * Measuring is injected so this runs in Bun tests with a fake metric and in Remotion with real font metrics.
 */

/** Width in px of `text` at `fontSize`. */
export type Measure = (text: string, fontSize: number) => number;

export interface TitleFitOptions {
  maxWidth: number;
  /** The style's preferred sizes, largest first. */
  sizes: number[];
  maxLines?: number;
  /** Re-break a 2-line fit so both lines are as even as possible. */
  balance?: boolean;
}

export interface TitleFit {
  fontSize: number;
  lines: string[];
  /** Which text was used, and whether it fit within `maxLines`. */
  fit: "title" | "shortTitle" | "shrunk" | "clamped";
  text: string;
}

/** How far below the style's smallest size a title may shrink before falling back to the short title. */
export const FLOOR_RATIO = 0.7;

/** The last resort before clamping: this share of the style's smallest size. */
export const CLAMP_RATIO = 0.5;

/** The style's sizes, then about 6% steps down to the floor (`ratio` of the smallest size). */
export function sizeLadder(sizes: number[], ratio = FLOOR_RATIO): number[] {
  const min = sizes.at(-1)!;
  const floor = Math.round(min * ratio);
  const out = [...sizes];
  let s = min;
  while (s > floor) {
    s = Math.max(floor, Math.floor(s * 0.94));
    out.push(s);
  }
  return out;
}

/** Greedy wrap on measured widths. A single word wider than the box still gets its own line. */
export function wrap(text: string, fontSize: number, maxWidth: number, measure: Measure): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (cur && measure(next, fontSize) > maxWidth) {
      lines.push(cur);
      cur = w;
    } else cur = next;
  }
  if (cur) lines.push(cur);
  return lines;
}

function balance(lines: string[], fontSize: number, maxWidth: number, measure: Measure): string[] {
  if (lines.length !== 2) return lines;
  const words = lines.join(" ").split(" ");
  let best = lines;
  let bestW = Math.max(...lines.map((l) => measure(l, fontSize)));
  for (let k = 1; k < words.length; k++) {
    const cand = [words.slice(0, k).join(" "), words.slice(k).join(" ")];
    const w = Math.max(...cand.map((l) => measure(l, fontSize)));
    if (w <= maxWidth && w < bestW) [best, bestW] = [cand, w];
  }
  return best;
}

function tryFit(text: string, o: TitleFitOptions, measure: Measure, ratio = FLOOR_RATIO): { fontSize: number; lines: string[] } | null {
  const maxLines = o.maxLines ?? 2;
  for (const fontSize of sizeLadder(o.sizes, ratio)) {
    const lines = wrap(text, fontSize, o.maxWidth, measure);
    if (lines.length <= maxLines && lines.every((l) => measure(l, fontSize) <= o.maxWidth)) {
      return { fontSize, lines: o.balance ? balance(lines, fontSize, o.maxWidth, measure) : lines };
    }
  }
  return null;
}

export function fitTitle(title: string, shortTitle: string | undefined, o: TitleFitOptions, measure: Measure): TitleFit {
  const t = title.trim();
  const short = shortTitle?.trim();
  const a = tryFit(t, o, measure);
  if (a) return { ...a, fit: "title", text: t };
  if (short) {
    const b = tryFit(short, o, measure);
    if (b) return { ...b, fit: "shortTitle", text: short };
  }
  // Neither fits: the shorter text keeps shrinking, then is clamped to maxLines. Never "…", never more lines.
  const text = short && measure(short, 1) < measure(t, 1) ? short : t;
  const c = tryFit(text, o, measure, CLAMP_RATIO);
  if (c) return { ...c, fit: "shrunk", text };
  const fontSize = sizeLadder(o.sizes, CLAMP_RATIO).at(-1)!;
  // A single word wider than the box: shrink just enough for the widest word.
  const widest = Math.max(...text.split(/\s+/).map((w) => measure(w, fontSize)));
  const size = widest > o.maxWidth ? Math.floor((fontSize * o.maxWidth) / widest) : fontSize;
  const lines = wrap(text, size, o.maxWidth, measure).slice(0, o.maxLines ?? 2);
  return { fontSize: size, lines, fit: "clamped", text };
}
