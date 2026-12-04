import type { ClipFraming } from "@studio/shared";
import { spawnTracked } from "../media/children.ts";

/**
 * Steady 9:16 framing on the pastor: one crop position per clip, from where the motion is.
 *
 * On a church stage the preacher is what moves; the backdrop, the screen and the band gear mostly do not.
 * Frames are compared half a second apart at low resolution. Only large changes count (twinkling lights and
 * camera noise stay under the threshold), frame pairs where most of the picture changed (a camera cut or a
 * slide change) are skipped, and the crop goes where the 9:16 window holds the most motion.
 *
 * Two guards for what a single steady crop gets wrong:
 * - A pastor who walks the stage spreads the motion wider than the crop. Then the clip is `fit`: the whole
 *   frame over a blurred fill, so the pastor never leaves the picture.
 * - A side screen showing the pastor live (IMAG) moves as much as the pastor. Columns are weighted toward the
 *   centre of the frame, where the camera operator keeps the pastor, so the crop does not lock onto the screen.
 */

export type Framing = { framing: Extract<ClipFraming, "crop">; x: number } | { framing: Extract<ClipFraming, "fit"> };

export const ANALYSIS_WIDTH = 192;
/** Per-pixel change (0–255) that counts as motion. Twinkle lights and sensor noise sit below it. */
const PIXEL_THRESHOLD = 25;
/** A frame pair where more than this share of pixels changed is a cut or a slide change, not a person. */
const CUT_SHARE = 0.2;

/** Motion energy per column, summed over all usable frame pairs `lag` frames apart. */
export function motionColumns(frames: Uint8Array[], width: number, height: number, lag = 2): Float64Array {
  const cols = new Float64Array(width);
  const pairCols = new Float64Array(width);
  for (let f = lag; f < frames.length; f++) {
    const a = frames[f]!;
    const b = frames[f - lag]!;
    pairCols.fill(0);
    let changed = 0;
    for (let y = 0; y < height; y++) {
      const row = y * width;
      for (let x = 0; x < width; x++) {
        const d = Math.abs(a[row + x]! - b[row + x]!);
        if (d > PIXEL_THRESHOLD) {
          pairCols[x]! += d;
          changed++;
        }
      }
    }
    if (changed > CUT_SHARE * width * height) continue;
    for (let x = 0; x < width; x++) cols[x]! += pairCols[x]!;
  }
  return cols;
}

/** The motion share a 9:16 crop must be able to hold; wider than this and the clip is `fit`. */
export const FIT_SHARE = 0.8;
/** Edge columns count this much of a centre column (a smooth falloff between). */
const EDGE_WEIGHT = 0.6;

/** Columns weighted toward the frame centre: an IMAG screen at the side loses to the pastor in the middle. */
export function centreWeighted(cols: Float64Array): Float64Array {
  const w = cols.length;
  const out = new Float64Array(w);
  for (let x = 0; x < w; x++) {
    const off = (x + 0.5 - w / 2) / (w / 2); // -1 … 1
    out[x] = cols[x]! * (1 - (1 - EDGE_WEIGHT) * off * off);
  }
  return out;
}

/** Width (in columns) of the narrowest run of columns holding `share` of all the motion. */
export function motionSpread(cols: Float64Array, share = FIT_SHARE): number {
  let total = 0;
  for (const c of cols) total += c;
  if (total <= 0) return 0;
  const need = total * share;
  let best = cols.length;
  let sum = 0;
  let lo = 0;
  for (let hi = 0; hi < cols.length; hi++) {
    sum += cols[hi]!;
    while (sum - cols[lo]! >= need) sum -= cols[lo++]!;
    if (sum >= need) best = Math.min(best, hi - lo + 1);
  }
  return best;
}

/** Crop on the motion, or fit the whole frame when the motion is wider than the crop. Null when nothing moved. */
export function chooseFraming(cols: Float64Array, windowCols: number): { framing: "crop"; left: number } | { framing: "fit" } | null {
  if (motionSpread(cols) > Math.round(windowCols)) return { framing: "fit" };
  const left = bestWindow(centreWeighted(cols), windowCols);
  return left == null ? null : { framing: "crop", left };
}

/**
 * The crop's left edge (in analysis columns) whose window of `windowCols` holds the most motion, centred on
 * that motion. Null when nothing moved (then the caller centres the crop).
 */
export function bestWindow(cols: Float64Array, windowCols: number): number | null {
  const w = cols.length;
  // Whole columns: a fractional width would index between columns and turn the sliding sum into NaN.
  const win = Math.max(1, Math.min(Math.round(windowCols), w));
  let total = 0;
  for (const c of cols) total += c;
  if (total <= 0) return null;
  let sum = 0;
  for (let x = 0; x < win; x++) sum += cols[x]!;
  let best = sum;
  let bestX = 0;
  for (let x = 1; x + win <= w; x++) {
    sum += cols[x + win - 1]! - cols[x - 1]!;
    if (sum > best) {
      best = sum;
      bestX = x;
    }
  }
  // Centre on the motion's centroid inside the best window, so a pastor at the window's edge is not cut.
  let m = 0;
  let mx = 0;
  for (let x = bestX; x < bestX + win; x++) {
    m += cols[x]!;
    mx += x * cols[x]!;
  }
  const centroid = mx / m;
  return Math.min(Math.max(centroid - win / 2, 0), w - win);
}

/** Crop width for a 9:16 window of a frame `height` tall (even, as x264 needs). */
export function cropWidth(width: number, height: number): number {
  return Math.min(width, Math.round((height * 9) / 16 / 2) * 2);
}

/** Read grey frames of [start, start+duration) at 4 fps and choose the clip's framing (crop x in source pixels). */
export async function findFraming(
  input: string,
  source: { width: number; height: number },
  startSeconds: number,
  durationSeconds: number,
  signal?: AbortSignal,
): Promise<Framing> {
  const cw = cropWidth(source.width, source.height);
  const centred: Framing = { framing: "crop", x: Math.round((source.width - cw) / 2 / 2) * 2 };
  if (cw >= source.width) return { framing: "crop", x: 0 };
  const w = ANALYSIS_WIDTH;
  const h = Math.max(2, Math.round((source.height / source.width) * w));
  const proc = await spawnTracked(() =>
    Bun.spawn(
    [
      "ffmpeg", "-v", "error", "-ss", startSeconds.toFixed(3), "-t", durationSeconds.toFixed(3), "-i", input,
      "-vf", `fps=4,scale=${w}:${h},format=gray`, "-f", "rawvideo", "-",
    ],
      { stdin: "ignore", stdout: "pipe", stderr: "pipe", signal, killSignal: "SIGKILL" },
    ),
  );
  const [buf, stderr, code] = await Promise.all([new Response(proc.stdout).arrayBuffer(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`ffmpeg (framing) exited ${code}: ${stderr.trim().split("\n").slice(-3).join(" | ")}`);
  const bytes = new Uint8Array(buf);
  const frameSize = w * h;
  const frames: Uint8Array[] = [];
  for (let off = 0; off + frameSize <= bytes.length; off += frameSize) frames.push(bytes.subarray(off, off + frameSize));
  const choice = chooseFraming(motionColumns(frames, w, h), (cw / source.width) * w);
  if (choice == null) return centred;
  if (choice.framing === "fit") return choice;
  const x = Math.round(((choice.left / w) * source.width) / 2) * 2;
  return { framing: "crop", x: Math.min(Math.max(x, 0), source.width - cw) };
}
