import { type CaptionLayerProps, type CaptionStyleId, type CaptionStyleProps, isCaptionStyleId, uniqueFrames } from "@studio/captions";
import type { CaptionLine } from "@studio/shared";
import { link, mkdir, readdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";

/**
 * Remotion caption renderer (behind STUDIO_CAPTION_RENDERER=remotion; the default stays resvg).
 *
 * Remotion draws only the graphics (captions, title, logo, lower third, scripture) as a transparent 1080x1920
 * layer at the source frame rate. reel-render's one ffmpeg pass then overlays that layer instead of the resvg
 * strips: same crop, fades, loudness and encode. See SPEED.md in the design sandbox for why this beats rendering the
 * whole video in Remotion.
 */

export type CaptionRenderer = "resvg" | "remotion";

/** STUDIO_CAPTION_RENDERER: `resvg` (default, today's pipeline) or `remotion`. */
export function captionRenderer(env: Record<string, string | undefined> = process.env): CaptionRenderer {
  const v = env.STUDIO_CAPTION_RENDERER?.trim().toLowerCase() || "resvg";
  if (v !== "resvg" && v !== "remotion") throw new Error(`STUDIO_CAPTION_RENDERER must be "resvg" or "remotion", not "${v}"`);
  return v;
}

/**
 * STUDIO_CAPTION_STYLE: one style for every clip until churches and clips can pick one. Blank (the default): no style
 * chosen, so the default look is used (`DEFAULT_CAPTION_LOOK`: On air captions only).
 */
export function captionStyle(env: Record<string, string | undefined> = process.env): CaptionStyleId | null {
  const v = env.STUDIO_CAPTION_STYLE?.trim();
  if (!v) return null;
  if (!isCaptionStyleId(v)) throw new Error(`STUDIO_CAPTION_STYLE "${v}" is not a caption style`);
  return v;
}

/**
 * Captions are stored in capitals (`displayText`). Styles that read in sentence case get each word's casing back from
 * the transcript the captions were built from: a caption word takes the transcript word that starts at the same time
 * and reads the same in capitals. A word the pastor retyped has no match and is lower-cased ("I" stays "I"), with a
 * capital after a sentence end. Word counts never change, so timing is untouched.
 */
export function sentenceCaseLines(lines: CaptionLine[], transcript: { text: string; startSeconds: number }[], clipStartSeconds: number): CaptionLine[] {
  const tokens = transcript.flatMap((w) => w.text.trim().split(/\s+/).filter(Boolean).map((text) => ({ text, start: Math.max(0, w.startSeconds - clipStartSeconds) })));
  let sentenceStart = true;
  return lines.map((l) => {
    const words = l.text.split(" ");
    const cased = words.map((caption, k) => {
      const start = l.words?.[k] ?? l.startSeconds;
      const match = tokens.find((t) => Math.abs(t.start - start) < 0.0015 && t.text.toUpperCase() === caption);
      let out = match ? match.text : caption === "I" || caption.startsWith("I'") ? caption.charAt(0) + caption.slice(1).toLowerCase() : caption.toLowerCase();
      if (!match && sentenceStart) out = out.charAt(0).toUpperCase() + out.slice(1);
      sentenceStart = /[.!?]["”’)]?$/.test(caption);
      return out;
    });
    return { ...l, text: cased.join(" ") };
  });
}

/**
 * Where a shorter overlay title comes from when the clip title can't fit on 2 lines. The spec wants an AI-written
 * one; until then nothing is suggested and the title policy (title-fit.ts) shrinks instead. Never "…".
 */
export type ShortTitleSource = (title: string) => Promise<string | null>;
export const noShortTitle: ShortTitleSource = async () => null;

/**
 * The rest of a clip's style inputs: church branding, title toggle, scripture, a speaker override. The branding
 * settings slice plugs in here; until then nothing is added (each style's own look, its default title setting).
 */
export type CaptionPropsSource = (clip: { id: string; title: string; churchId: string; sermonId: string }) => Promise<Partial<CaptionStyleProps> & { style?: CaptionStyleId }>;

let propsSource: CaptionPropsSource = async () => ({});
let shortTitles: ShortTitleSource = noShortTitle;

/** Replace the props source (the branding slice; scripts and tests). Returns the previous one. */
export function setCaptionPropsSource(source: CaptionPropsSource): CaptionPropsSource {
  const prev = propsSource;
  propsSource = source;
  return prev;
}

/** Replace the short-title source (an AI suggestion later). Returns the previous one. */
export function setShortTitleSource(source: ShortTitleSource): ShortTitleSource {
  const prev = shortTitles;
  shortTitles = source;
  return prev;
}

export const captionPropsFor: CaptionPropsSource = (clip) => propsSource(clip);
export const shortTitleFor: ShortTitleSource = (title) => shortTitles(title);

/** Remotion's Chrome tabs per render. Measured best on the 18-core dev Mac (SPEED.md); override per machine. */
export function captionConcurrency(env: Record<string, string | undefined> = process.env): number | null {
  const n = Number(env.STUDIO_REMOTION_CONCURRENCY);
  return Number.isInteger(n) && n > 0 ? n : null;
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
