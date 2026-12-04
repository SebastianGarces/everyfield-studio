/**
 * Steady 9:16 framing on the pastor: one crop position per clip, from where the motion is.
 *
 * On a church stage the preacher is what moves; the backdrop, the screen and the band gear mostly do not.
 * Frames are compared half a second apart at low resolution. Only large changes count (twinkling lights and
 * camera noise stay under the threshold), frame pairs where most of the picture changed (a camera cut or a
 * slide change) are skipped, and the crop goes where the 9:16 window holds the most motion.
 */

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

/** Read grey frames of [start, start+duration) at 4 fps and return the crop's left edge in source pixels. */
export async function findCropX(
  input: string,
  source: { width: number; height: number },
  startSeconds: number,
  durationSeconds: number,
): Promise<number> {
  const cw = cropWidth(source.width, source.height);
  const centred = Math.round((source.width - cw) / 2 / 2) * 2;
  if (cw >= source.width) return 0;
  const w = ANALYSIS_WIDTH;
  const h = Math.max(2, Math.round((source.height / source.width) * w));
  const proc = Bun.spawn(
    [
      "ffmpeg", "-v", "error", "-ss", startSeconds.toFixed(3), "-t", durationSeconds.toFixed(3), "-i", input,
      "-vf", `fps=4,scale=${w}:${h},format=gray`, "-f", "rawvideo", "-",
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  const [buf, stderr, code] = await Promise.all([new Response(proc.stdout).arrayBuffer(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`ffmpeg (framing) exited ${code}: ${stderr.trim().split("\n").slice(-3).join(" | ")}`);
  const bytes = new Uint8Array(buf);
  const frameSize = w * h;
  const frames: Uint8Array[] = [];
  for (let off = 0; off + frameSize <= bytes.length; off += frameSize) frames.push(bytes.subarray(off, off + frameSize));
  const left = bestWindow(motionColumns(frames, w, h), (cw / source.width) * w);
  if (left == null) return centred;
  const x = Math.round(((left / w) * source.width) / 2) * 2;
  return Math.min(Math.max(x, 0), source.width - cw);
}
