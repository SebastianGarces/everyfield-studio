import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { evalRate, type ProbeResult, renderTarget, run, SEAM_FRAME, seamAudioArgs, seamFramesArgs } from "../media/ffmpeg.ts";
import { findOverlap, type PartFacts, parseCreationTime, parseTimecode, pictureDifference, type SeamEvidence } from "./order.ts";

/** Sound is compared at 8 kHz: plenty to match a waveform, and a 30 s tail is one 256k-point FFT. */
export const SEAM_AUDIO_RATE = 8000;
/** How far back an overlap is looked for. */
const TAIL_SECONDS = 30;
const HEAD_SECONDS = 2;

/** What one file's ends look and sound like. */
export interface SeamSample {
  firstFrame: Uint8Array | null;
  lastFrame: Uint8Array | null;
  /** Picture change between the first two frames, and between the last two. */
  startMotion: number | null;
  endMotion: number | null;
  head: Float32Array | null;
  tail: Float32Array | null;
}

export function partFacts(input: { id: string; name: string; lastModifiedMs?: number | null }, probed: ProbeResult): PartFacts {
  const fps = evalRate(renderTarget(probed.video).fps) ?? 30;
  return {
    id: input.id,
    name: input.name,
    durationSeconds: probed.durationSeconds,
    createdAtMs: parseCreationTime(probed.creationTime),
    timecodeSeconds: parseTimecode(probed.timecode, fps),
    modifiedAtMs: input.lastModifiedMs ?? null,
  };
}

/** Read the first and last frame and the first and last seconds of sound. Missing pieces are null. */
export async function sampleSeams(path: string, probed: ProbeResult, signal?: AbortSignal): Promise<SeamSample> {
  const dir = await mkdtemp(join(tmpdir(), "studio-seam-"));
  const frameBytes = SEAM_FRAME.width * SEAM_FRAME.height;
  const read = async <T>(args: string[], out: string, parse: (b: ArrayBuffer) => T | null): Promise<T | null> => {
    try {
      await run("ffmpeg", args, { signal });
      return parse(await Bun.file(out).arrayBuffer());
    } catch (err) {
      if (signal?.aborted) throw err;
      return null;
    }
  };
  try {
    const f = (n: string) => join(dir, n);
    const tailFrame = Math.min(3, Math.max(0.5, probed.durationSeconds));
    // Whole frames only, oldest first.
    const frames = (b: ArrayBuffer) => Array.from({ length: Math.floor(b.byteLength / frameBytes) }, (_, k) => new Uint8Array(b, k * frameBytes, frameBytes));
    const [first, last, head, tail] = await Promise.all([
      read(seamFramesArgs(path, f("first.gray"), "start", 0), f("first.gray"), frames),
      read(seamFramesArgs(path, f("last.gray"), "end", tailFrame), f("last.gray"), frames),
      probed.hasAudio
        ? read(seamAudioArgs(path, f("head.f32"), "start", HEAD_SECONDS, SEAM_AUDIO_RATE), f("head.f32"), (b) => new Float32Array(b, 0, b.byteLength >> 2))
        : null,
      probed.hasAudio
        ? read(seamAudioArgs(path, f("tail.f32"), "end", Math.min(TAIL_SECONDS, probed.durationSeconds), SEAM_AUDIO_RATE), f("tail.f32"), (b) => new Float32Array(b, 0, b.byteLength >> 2))
        : null,
    ]);
    const motion = (a?: Uint8Array, b?: Uint8Array) => (a && b ? pictureDifference(a, b) : null);
    return {
      firstFrame: first?.[0] ?? null,
      lastFrame: last?.at(-1) ?? null,
      startMotion: motion(first?.[0], first?.[1]),
      endMotion: motion(last?.at(-2), last?.at(-1)),
      head,
      tail,
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Compare every file's end with every other file's start. */
export function compareSeams(samples: SeamSample[]): SeamEvidence {
  const n = samples.length;
  const picture: (number | null)[][] = [];
  const overlap: SeamEvidence["overlap"] = [];
  for (let i = 0; i < n; i++) {
    picture.push([]);
    overlap.push([]);
    for (let j = 0; j < n; j++) {
      const a = samples[i]!;
      const b = samples[j]!;
      if (i === j) {
        picture[i]!.push(null);
        overlap[i]!.push(null);
        continue;
      }
      const d = a.lastFrame && b.firstFrame ? pictureDifference(a.lastFrame, b.firstFrame) : Number.NaN;
      picture[i]!.push(Number.isFinite(d) ? d : null);
      overlap[i]!.push(a.tail && b.head ? findOverlap(a.tail, b.head, SEAM_AUDIO_RATE) : null);
    }
  }
  return { picture, overlap, motion: { start: samples.map((s) => s.startMotion), end: samples.map((s) => s.endMotion) } };
}
