import { type CaptionLayerProps, type CaptionStyleId, type CaptionStyleProps, uniqueFrames } from "@studio/captions";
import type { CaptionLine } from "@studio/shared";
import { link, mkdir, readdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";

/**
 * Remotion caption renderer: the default. STUDIO_CAPTION_RENDERER=resvg is the kill switch back to the old pipeline
 * (white all-caps strips, no styles or branding).
 *
 * Remotion draws only the graphics (captions, title, logo, lower third, scripture) as a transparent 1080x1920
 * layer at the source frame rate. reel-render's one ffmpeg pass then overlays that layer instead of the resvg
 * strips: same crop, fades, loudness and encode. See SPEED.md in the design sandbox for why this beats rendering the
 * whole video in Remotion.
 */

export type CaptionRenderer = "resvg" | "remotion";

/** STUDIO_CAPTION_RENDERER: `remotion` (default: caption styles and branding) or `resvg` (the kill switch). */
export function captionRenderer(env: Record<string, string | undefined> = process.env): CaptionRenderer {
  const v = env.STUDIO_CAPTION_RENDERER?.trim().toLowerCase() || "remotion";
  if (v !== "resvg" && v !== "remotion") throw new Error(`STUDIO_CAPTION_RENDERER must be "remotion" or "resvg", not "${v}"`);
  return v;
}

/**
 * Recase captions stored in capitals (clips made before captions kept their case: `captionsCased` false). A caption
 * word takes the transcript word that starts at the same time and reads the same in capitals. A word the pastor
 * retyped ("BRIAN" fixed to "BRYAN") has no such match: it keeps the capital of the transcript word it replaced
 * ("Brian", so "Bryan"), else it is lower-cased ("I" stays "I"), with a capital after a sentence end. Word counts
 * never change, so timing is untouched.
 */
export function sentenceCaseLines(lines: CaptionLine[], transcript: { text: string; startSeconds: number }[], clipStartSeconds: number): CaptionLine[] {
  const tokens = transcript.flatMap((w) => w.text.trim().split(/\s+/).filter(Boolean).map((text) => ({ text, start: Math.max(0, w.startSeconds - clipStartSeconds) })));
  let sentenceStart = true;
  return lines.map((l) => {
    const words = l.text.split(" ");
    const cased = words.map((caption, k) => {
      const start = l.words?.[k] ?? l.startSeconds;
      const at = tokens.filter((t) => Math.abs(t.start - start) < 0.0015);
      const match = at.find((t) => t.text.toUpperCase() === caption);
      let out = match ? match.text : caption === "I" || caption.startsWith("I'") ? caption.charAt(0) + caption.slice(1).toLowerCase() : caption.toLowerCase();
      const capitalised = !match && at.length === 1 && /^[^a-z]*[A-Z]/.test(at[0]!.text);
      if (!match && (sentenceStart || capitalised)) out = out.replace(/[a-z]/, (c) => c.toUpperCase());
      sentenceStart = /[.!?]["”’)]?$/.test(caption);
      return out;
    });
    return { ...l, text: cased.join(" ") };
  });
}

/** Remotion's Chrome tabs per render. Measured best on the 18-core dev Mac (SPEED.md); override per machine. */
export function captionConcurrency(env: Record<string, string | undefined> = process.env): number | null {
  const n = Number(env.STUDIO_REMOTION_CONCURRENCY);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/**
 * Make sure Remotion's Chrome (chrome-headless-shell, about 140 MB to download, 459 MB unpacked) is on disk, and
 * download it if not. Remotion keeps it in `node_modules/.remotion` under the nearest package.json above the process's
 * working directory: for the API and worker (run from `apps/api`) that is `apps/api/node_modules/.remotion`.
 * `bun run --filter '@studio/api' remotion:browser` runs this once ahead of a deploy; the worker also runs it in the
 * background at start, so a missing browser is fetched at boot instead of during a pastor's render.
 */
export async function ensureCaptionBrowser(log: (message: string) => void = console.log): Promise<string> {
  const { ensureBrowser } = await import("@remotion/renderer");
  const status = await ensureBrowser({ logLevel: "info" });
  const where = "path" in status ? status.path : status.type;
  log(`remotion browser ready: ${where}`);
  return where;
}

/** At worker start: fetch the browser in the background when Remotion is the renderer. Never fatal; logged. */
export function warmCaptionBrowser(env: Record<string, string | undefined> = process.env): void {
  let renderer: CaptionRenderer;
  try {
    renderer = captionRenderer(env);
  } catch {
    return; // a bad STUDIO_CAPTION_RENDERER fails each render job with its own message
  }
  if (renderer !== "remotion") return;
  console.log("remotion browser: checking (downloads once if missing)");
  ensureCaptionBrowser().catch((err: unknown) => console.error(`remotion browser: not ready, renders will try again (${err instanceof Error ? err.message : String(err)})`));
}

const BROWSER_DOWNLOAD_FAILED = /^Could not download (Chrome Headless Shell|Chrome for Testing) from /;

/**
 * One plain line for a clip whose caption layer failed (Remotion's own error is long and technical; the worker log
 * keeps it in full).
 */
export function plainCaptionError(err: unknown): string {
  // Only the message, and only the renderer's own download failure (`@remotion/renderer` BrowserFetcher: "Could not
  // download Chrome Headless Shell from <url>: …"). Stack frames name the browser code for unrelated failures too.
  const message = err instanceof Error ? err.message : String(err);
  if (BROWSER_DOWNLOAD_FAILED.test(message)) {
    return "Studio couldn't download the browser it draws captions with. Check the internet connection, then try the clip again.";
  }
  return "Studio couldn't draw this clip's captions. Try the clip again; if it keeps failing, the details are in the worker log.";
}

let bundled: Promise<string> | null = null;

/**
 * The compositions bundled with webpack, once per process (a few seconds), or a bundle built ahead of time
 * (STUDIO_REMOTION_BUNDLE, a directory or URL made by `bundle()`).
 */
export function captionBundle(env: Record<string, string | undefined> = process.env): Promise<string> {
  if (env.STUDIO_REMOTION_BUNDLE) return Promise.resolve(env.STUDIO_REMOTION_BUNDLE);
  bundled ??= (async () => {
    const { bundle } = await import("@remotion/bundler");
    const pkg = dirname(Bun.resolveSync("@studio/captions/package.json", import.meta.dir));
    return bundle({ entryPoint: join(pkg, "src/remotion/index.ts"), publicDir: join(pkg, "public") });
  })();
  bundled.catch(() => (bundled = null));
  return bundled;
}

export interface CaptionLayerJob {
  style: CaptionStyleId;
  props: CaptionStyleProps;
  /** Source frame rate as a number (30000/1001 for NTSC), and the clip length. */
  fps: number;
  durationSeconds: number;
  /** A scratch directory the layer is written into; the caller removes it. */
  workDir: string;
  signal?: AbortSignal;
  onProgress?: (fraction: number) => void;
  env?: Record<string, string | undefined>;
}

/**
 * Render the style as a transparent layer: a PNG sequence at the source frame rate (the fastest correct option,
 * see SPEED.md). Only frames whose picture can change are drawn (`uniqueFrames`); every other frame is a hard link to
 * the last drawn one, so the sequence still has one file per clip frame. Returns the ffmpeg input args that read it,
 * for `reelArgs({ captions: { layerInput } })`.
 */
export async function renderCaptionLayer(job: CaptionLayerJob): Promise<{ layerInput: string[]; frames: number; drawn: number }> {
  const { renderFrames, selectComposition, makeCancelSignal } = await import("@remotion/renderer");
  const serveUrl = await captionBundle(job.env);
  const base: CaptionLayerProps = { ...job.props, fps: job.fps, durationSeconds: job.durationSeconds };
  const total = Math.max(1, Math.round(job.durationSeconds * job.fps));
  const frameMap = uniqueFrames(job.style, base);
  const inputProps = { ...base, frameMap } as unknown as Record<string, unknown>;
  const composition = await selectComposition({ serveUrl, id: job.style, inputProps });
  // The links below fill exactly `total` frames, so the composition (calculateMetadata) must agree on the length.
  if (composition.durationInFrames !== total) throw new Error(`caption layer is ${total} frames but the composition is ${composition.durationInFrames}`);
  const drawnDir = join(job.workDir, "layer-drawn");
  const dir = join(job.workDir, "layer");
  for (const d of [drawnDir, dir]) {
    await rm(d, { recursive: true, force: true });
    await mkdir(d, { recursive: true });
  }
  const cancel = makeCancelSignal();
  const abort = () => cancel.cancel();
  job.signal?.addEventListener("abort", abort, { once: true });
  try {
    await renderFrames({
      serveUrl,
      composition,
      inputProps,
      imageFormat: "png",
      outputDir: drawnDir,
      frameRange: [0, frameMap.length - 1],
      concurrency: captionConcurrency(job.env),
      cancelSignal: cancel.cancelSignal,
      onStart: () => {},
      onFrameUpdate: (done) => job.onProgress?.(done / frameMap.length),
      logLevel: "error",
    });
  } finally {
    job.signal?.removeEventListener("abort", abort);
  }
  job.signal?.throwIfAborted();
  const drawn = (await readdir(drawnDir)).filter((f) => f.endsWith(".png")).sort();
  if (drawn.length !== frameMap.length) throw new Error(`caption layer drew ${drawn.length} of ${frameMap.length} frames`);
  // Clip frame x shows the last drawn frame at or before it.
  const width = String(total - 1).length;
  let k = 0;
  for (let x = 0; x < total; x++) {
    while (k + 1 < frameMap.length && frameMap[k + 1]! <= x) k++;
    await link(join(drawnDir, drawn[k]!), join(dir, `f${String(x).padStart(width, "0")}.png`));
  }
  // Frame n of the layer is shown at n / fps, the same instant as frame n of the cut (both start at 0).
  return { layerInput: ["-framerate", fpsArg(job.fps), "-start_number", "0", "-i", join(dir, `f%0${width}d.png`)], frames: total, drawn: drawn.length };
}

/** A frame rate for ffmpeg: NTSC rates as exact fractions. */
export function fpsArg(fps: number): string {
  for (const base of [24, 30, 60]) if (Math.abs(fps - (base * 1000) / 1001) < 1e-9) return `${base * 1000}/1001`;
  return String(fps);
}

/** ffprobe's "30000/1001" as a number, with near-NTSC averages snapped to the exact NTSC rate. */
export function parseRate(rate: string | null | undefined, fallback = 30): number {
  if (!rate) return fallback;
  const [n, d] = rate.split("/").map(Number);
  const v = d ? n! / d : n!;
  if (!Number.isFinite(v) || v <= 0) return fallback;
  for (const base of [24, 30, 60]) if (Math.abs(v - (base * 1000) / 1001) < 0.005) return (base * 1000) / 1001;
  return v;
}
