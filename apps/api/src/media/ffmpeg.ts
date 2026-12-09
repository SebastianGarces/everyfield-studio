import { EDIT_RULES, REEL_ASPECT } from "@studio/shared";
import { spawnTracked } from "./children.ts";

/** Pure ffmpeg/ffprobe argument builders (unit-tested) plus a thin runner on Bun.spawn. */

export function probeArgs(input: string): string[] {
  return [
    "-v", "error",
    "-show_entries",
    "format=duration,format_name:format_tags=creation_time,timecode:stream=codec_type,codec_name,width,height,pix_fmt,avg_frame_rate,duration,sample_rate,channels:stream_tags=creation_time,timecode",
    "-of", "json", input,
  ];
}

/**
 * 16 kHz mono 16-bit WAV: the input for speech/music/silence analysis and for a local transcriber. Always the
 * first audio stream, the same one the render uses (ffmpeg's default pick is the stream with most channels).
 */
export function extractAudioArgs(input: string, output: string, range?: { startSeconds: number; endSeconds: number }): string[] {
  const seek = range ? ["-ss", range.startSeconds.toFixed(3), "-to", range.endSeconds.toFixed(3)] : [];
  return ["-y", ...seek, "-i", input, "-map", "0:a:0", "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", output];
}

export interface Keep {
  startSeconds: number;
  endSeconds: number;
}

/** Short fades at every cut so a removed pause never clicks (`cut_pauses.py` used 12 ms). */
const CUT_FADE = 0.012;

/** Trim the kept segments out of input `n` and join them: audio only, or audio and video. */
function keepChains(n: number, keeps: Keep[], withVideo: boolean): { filter: string; v: string; a: string } {
  if (keeps.length === 0) throw new Error("no segments to keep");
  const parts: string[] = [];
  let labels = "";
  keeps.forEach((k, i) => {
    const a = k.startSeconds.toFixed(3);
    const b = k.endSeconds.toFixed(3);
    const fadeOut = Math.max(0, k.endSeconds - k.startSeconds - CUT_FADE).toFixed(3);
    if (withVideo) parts.push(`[${n}:v:0]trim=${a}:${b},setpts=PTS-STARTPTS[kv${i}]`);
    parts.push(
      `[${n}:a:0]atrim=${a}:${b},asetpts=PTS-STARTPTS,afade=t=in:d=${CUT_FADE},afade=t=out:st=${fadeOut}:d=${CUT_FADE}[ka${i}]`,
    );
    labels += withVideo ? `[kv${i}][ka${i}]` : `[ka${i}]`;
  });
  parts.push(`${labels}concat=n=${keeps.length}:v=${withVideo ? 1 : 0}:a=1${withVideo ? "[sv]" : ""}[sa]`);
  return { filter: parts.join(";"), v: "[sv]", a: "[sa]" };
}

const LOUDNORM = `I=${EDIT_RULES.loudnessLufs}:TP=-1.5:LRA=11`;

/** Every audio part of the master is 48 kHz stereo; loudness is measured on exactly that. */
const AUDIO_FMT = "aresample=48000,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo";

/**
 * Evens out slow level changes (a pastor stepping away from the mic) over a ~6 s window before loudnorm sets
 * the overall level. On the synthetic service, loud and quiet stretches 9 dB apart end 0.2 dB apart; with
 * loudnorm alone they stay 6.5 dB apart. Max gain 10× so a short pause is never pumped up into hiss.
 */
const EVEN_VOLUME = "dynaudnorm=f=400:g=15:p=0.9:m=10";

/**
 * First loudness pass: measure the edited sermon audio (audio-only decode, fast). Prints JSON to stderr. The
 * chain matches the render's up to loudnorm, so a mono or 5.1 raw is measured as the stereo it becomes.
 */
export function measureLoudnessArgs(raw: string, plan: { startSeconds: number; endSeconds: number; keeps: Keep[] }): string[] {
  const chains = keepChains(0, plan.keeps, false);
  return [
    "-y", "-ss", plan.startSeconds.toFixed(3), "-to", plan.endSeconds.toFixed(3), "-i", raw,
    "-vn", "-filter_complex", `${chains.filter};${chains.a}${AUDIO_FMT},${EVEN_VOLUME},loudnorm=${LOUDNORM}:print_format=json[out]`,
    "-map", "[out]", "-f", "null", "-",
  ];
}

export interface LoudnessMeasurement {
  input_i: string;
  input_tp: string;
  input_lra: string;
  input_thresh: string;
  target_offset: string;
}

export function parseLoudness(stderr: string): LoudnessMeasurement {
  const start = stderr.lastIndexOf("{");
  const end = stderr.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error("loudnorm printed no measurement");
  const m = JSON.parse(stderr.slice(start, end + 1)) as LoudnessMeasurement;
  if (!Number.isFinite(Number(m.input_i))) throw new Error(`loudnorm measured no loudness (input_i=${m.input_i}); is the sermon silent?`);
  return m;
}

export interface RenderInput {
  path: string;
  durationSeconds: number;
  hasAudio: boolean;
}

export interface RenderTarget {
  width: number;
  height: number;
  /** ffmpeg rate, e.g. "30" or "30000/1001". */
  fps: string;
}

const STANDARD_RATES = ["24000/1001", "24", "25", "30000/1001", "30", "50", "60000/1001", "60"];

/**
 * The output frame: the raw's own size (even, at most 1080p) and frame rate, so the sermon is never upscaled.
 * The rate snaps to the nearest standard one: a phone or stream recording's average rate is often an odd
 * fraction (477960000/15948227), which ffmpeg would carry into the master as a 1/1800037163 time base.
 */
export function renderTarget(video: { width: number; height: number; fps: string | null } | null): RenderTarget {
  if (!video) return { width: 1920, height: 1080, fps: "30" };
  const scale = Math.min(1, 1080 / Math.min(video.width, video.height));
  const even = (n: number) => Math.max(2, Math.round((n * scale) / 2) * 2);
  const rate = video.fps && evalRate(video.fps);
  return { width: even(video.width), height: even(video.height), fps: rate && rate >= 10 && rate <= 60 ? standardRate(rate) : "30" };
}

function standardRate(rate: number): string {
  const nearest = STANDARD_RATES.reduce((best, r) => (Math.abs(evalRate(r)! - rate) < Math.abs(evalRate(best)! - rate) ? r : best));
  return Math.abs(evalRate(nearest)! - rate) / rate < 0.01 ? nearest : String(Math.round(rate));
}

export function evalRate(r: string): number | null {
  const [a, b] = r.split("/").map(Number);
  const v = b ? a! / b : a!;
  return Number.isFinite(v) && v > 0 ? v : null;
}

/**
 * The edited master: [opening clip] + the trimmed sermon + [closing clip].
 *
 * Every part is brought to one frame size (letterboxed, never stretched), frame rate, pixel format and
 * 48 kHz stereo audio before the concat, so clips made in a different tool never fail the join. A clip with
 * no audio track gets silence of its own length. The sermon audio is evened (dynaudnorm), then gets two-pass
 * loudnorm (measured first);
 * the clips get single-pass loudnorm to the same target, so the volume stays even from start to end.
 */
/** Bring any video to the target frame: letterboxed (never stretched), one frame rate, yuv420p. */
function frameFilter(target: RenderTarget): string {
  return (
    `scale=${target.width}:${target.height}:force_original_aspect_ratio=decrease,` +
    `pad=${target.width}:${target.height}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,fps=${target.fps},format=yuv420p`
  );
}

export function renderEditArgs(opts: {
  raw: string;
  plan: { startSeconds: number; endSeconds: number; keeps: Keep[] };
  opening?: RenderInput | null;
  closing?: RenderInput | null;
  target: RenderTarget;
  loudness: LoudnessMeasurement | null;
  output: string;
}): string[] {
  const { target } = opts;
  const frame = frameFilter(target);
  const audioFmt = AUDIO_FMT;

  const inputs: string[] = ["-ss", opts.plan.startSeconds.toFixed(3), "-to", opts.plan.endSeconds.toFixed(3), "-i", opts.raw];
  const graph: string[] = [];
  const segments: string[] = [];
  let next = 1;

  const clip = (c: RenderInput, name: string) => {
    const vi = next++;
    inputs.push("-i", c.path);
    const d = c.durationSeconds.toFixed(3);
    graph.push(`[${vi}:v:0]trim=0:${d},setpts=PTS-STARTPTS,${frame}[${name}v]`);
    let ai = vi;
    if (!c.hasAudio) {
      ai = next++;
      inputs.push("-f", "lavfi", "-t", d, "-i", "anullsrc=r=48000:cl=stereo");
    }
    // apad + atrim: the clip's audio lasts exactly as long as its video, so the next part stays in sync.
    graph.push(
      `[${ai}:a:0]${audioFmt},${c.hasAudio ? `loudnorm=${LOUDNORM},${audioFmt},` : ""}apad,atrim=0:${d},asetpts=PTS-STARTPTS[${name}a]`,
    );
    segments.push(`[${name}v][${name}a]`);
  };

  if (opts.opening) clip(opts.opening, "op");

  const sermon = keepChains(0, opts.plan.keeps, true);
  graph.push(sermon.filter);
  const m = opts.loudness;
  const measured = m
    ? `:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}`
    : "";
  graph.push(`${sermon.v}${frame}[smv]`);
  graph.push(`${sermon.a}${audioFmt},${EVEN_VOLUME},loudnorm=${LOUDNORM}${measured},${audioFmt}[sma]`);
  segments.push("[smv][sma]");

  if (opts.closing) clip(opts.closing, "cl");

  graph.push(`${segments.join("")}concat=n=${segments.length}:v=1:a=1[vout][aout]`);
  return [
    "-y", ...inputs,
    "-filter_complex", graph.join(";"),
    "-map", "[vout]", "-map", "[aout]",
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "192k", "-ar", "48000",
    "-movflags", "+faststart",
    opts.output,
  ];
}

export interface JoinPart {
  path: string;
  durationSeconds: number;
  hasAudio: boolean;
  /** Seconds cut from the end of this file because the next file repeats them. */
  trimEndSeconds: number;
}

/**
 * ffconcat list for joining files without re-encoding. A file whose end the next one repeats gets an
 * `outpoint`: packets from there on are dropped (whole packets, so the cut lands within a frame).
 */
export function joinListFile(parts: JoinPart[]): string {
  const quote = (p: string) => `'${p.replaceAll("'", "'\\''")}'`;
  const lines = ["ffconcat version 1.0"];
  for (const p of parts) {
    lines.push(`file ${quote(p.path)}`);
    if (p.trimEndSeconds > 0) lines.push(`outpoint ${Math.max(0, p.durationSeconds - p.trimEndSeconds).toFixed(3)}`);
  }
  return `${lines.join("\n")}\n`;
}

/** Join files whose codecs match: stream copy of the first video and audio track (no camera telemetry). */
export function joinCopyArgs(list: string, output: string): string[] {
  return ["-y", "-f", "concat", "-safe", "0", "-i", list, "-map", "0:v:0", "-map", "0:a:0?", "-c", "copy", "-movflags", "+faststart", output];
}

/**
 * Join files whose formats differ: each is brought to one frame (`renderTarget` of the first file, so the
 * frame rate snaps to a standard one) and 48 kHz stereo, trimmed, then concatenated and encoded once.
 */
export function joinReencodeArgs(parts: JoinPart[], target: RenderTarget, output: string): string[] {
  const inputs: string[] = [];
  const graph: string[] = [];
  let labels = "";
  let next = 0;
  parts.forEach((p, k) => {
    const vi = next++;
    inputs.push("-i", p.path);
    const d = Math.max(0, p.durationSeconds - p.trimEndSeconds).toFixed(3);
    let ai = vi;
    if (!p.hasAudio) {
      ai = next++;
      inputs.push("-f", "lavfi", "-t", d, "-i", "anullsrc=r=48000:cl=stereo");
    }
    graph.push(`[${vi}:v:0]trim=0:${d},setpts=PTS-STARTPTS,${frameFilter(target)}[v${k}]`);
    graph.push(`[${ai}:a:0]${AUDIO_FMT},apad,atrim=0:${d},asetpts=PTS-STARTPTS[a${k}]`);
    labels += `[v${k}][a${k}]`;
  });
  graph.push(`${labels}concat=n=${parts.length}:v=1:a=1[vout][aout]`);
  return [
    "-y", ...inputs,
    "-filter_complex", graph.join(";"),
    "-map", "[vout]", "-map", "[aout]",
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "192k", "-ar", "48000",
    "-movflags", "+faststart",
    output,
  ];
}

/** Seam frames are this small and gray: enough to tell one shot from another, cheap to compare. */
export const SEAM_FRAME = { width: 64, height: 36 } as const;

/** Grayscale frames, as raw bytes: the first two (`from: "start"`), or all of the last `seconds`. */
export function seamFramesArgs(input: string, output: string, from: "start" | "end", seconds: number): string[] {
  const seek = from === "end" ? ["-sseof", (-seconds).toFixed(3)] : [];
  const limit = from === "start" ? ["-frames:v", "2"] : [];
  return ["-y", ...seek, "-i", input, "-map", "0:v:0", ...limit, "-vf", `scale=${SEAM_FRAME.width}:${SEAM_FRAME.height},format=gray`, "-f", "rawvideo", output];
}

/** Mono float samples of the first or last `seconds` of a file's first audio track. */
export function seamAudioArgs(input: string, output: string, from: "start" | "end", seconds: number, rate: number): string[] {
  const range = from === "end" ? ["-sseof", (-seconds).toFixed(3), "-i", input] : ["-i", input, "-t", seconds.toFixed(3)];
  return ["-y", ...range, "-map", "0:a:0", "-vn", "-ac", "1", "-ar", String(rate), "-f", "f32le", output];
}

/** Podcast audio: 128k MP3 from the master edit. */
export function podcastAudioArgs(input: string, output: string): string[] {
  return ["-y", "-i", input, "-vn", "-ac", "2", "-ar", "44100", "-c:a", "libmp3lame", "-b:a", "128k", output];
}

/**
 * 9:16 vertical reel (spec criterion 7): cut [start, end) of the master, a steady crop `cropX` pixels from the
 * left, scaled to 1080x1920, captions overlaid from an ffconcat list of PNG strips, short fades, and audio
 * levelled for phones (-14 LUFS, as the proven PoC did).
 */
type ReelFrame = { framing: "crop"; x: number; width: number; height: number } | { framing: "fit" };

/** The 9:16 picture of a reel at width x height: the steady crop, or the whole frame over a blurred fill. */
function reelFrame(f: ReelFrame, width: number, height: number): string {
  return f.framing === "crop"
    ? `[0:v:0]crop=${f.width}:${f.height}:${f.x}:0,scale=${width}:${height}:flags=lanczos,setsar=1`
    : `[0:v:0]split[bgsrc][fgsrc];` +
        `[bgsrc]scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},gblur=sigma=30,eq=brightness=-0.12[bg];` +
        `[fgsrc]scale=${width}:-2:flags=lanczos[fg];[bg][fg]overlay=0:(H-h)/2,setsar=1`;
}

/** The plain preview's size: half the reel, enough for the style picker's tiles and quick to make. */
export const PLAIN_PREVIEW = { width: 540, height: 960 } as const;

/**
 * A clip as the style picker plays it under each style: the same window and framing as its reel, with no captions,
 * fades or loudness pass, at half size and a quick encode. Styles are drawn over it live in the browser.
 */
export function plainPreviewArgs(opts: { input: string; output: string; startSeconds: number; endSeconds: number; frame: ReelFrame }): string[] {
  const d = (opts.endSeconds - opts.startSeconds).toFixed(3);
  return [
    "-y",
    "-ss", opts.startSeconds.toFixed(3),
    "-t", d,
    "-i", opts.input,
    "-filter_complex", `${reelFrame(opts.frame, PLAIN_PREVIEW.width, PLAIN_PREVIEW.height)},format=yuv420p[v]`,
    "-map", "[v]", "-map", "0:a:0?",
    "-t", d,
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "27", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "96k",
    "-movflags", "+faststart",
    opts.output,
  ];
}

export function reelArgs(opts: {
  input: string;
  output: string;
  startSeconds: number;
  endSeconds: number;
  /** A steady 9:16 crop, or the whole frame centred over a blurred fill (`fit`). */
  frame: ReelFrame;
  /**
   * Captions: an ffconcat list of PNG strips placed at `top` (resvg renderer), or a full-frame transparent layer
   * given as ffmpeg input args (Remotion renderer, `remotion-captions.ts`), or null for none.
   */
  captions: { list: string; top: number } | { layerInput: string[] } | null;
}): string[] {
  const { width, height } = REEL_ASPECT;
  const d = opts.endSeconds - opts.startSeconds;
  const fadeOut = Math.max(0, d - 0.3).toFixed(3);
  const base = reelFrame(opts.frame, width, height);
  const fades = `fade=t=in:d=0.2,fade=t=out:st=${fadeOut}:d=0.3,format=yuv420p`;
  const capTop = opts.captions && "list" in opts.captions ? opts.captions.top : 0;
  const capInput = !opts.captions ? [] : "list" in opts.captions ? ["-f", "concat", "-safe", "0", "-i", opts.captions.list] : opts.captions.layerInput;
  const video = opts.captions
    ? `${base}[base];[1:v:0]format=rgba[cap];[base][cap]overlay=0:${capTop}:eof_action=pass:format=auto,${fades}[v]`
    : `${base},${fades}[v]`;
  const audio = `[0:a:0]loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000,afade=t=in:d=0.15,afade=t=out:st=${fadeOut}:d=0.3[a]`;
  return [
    "-y",
    "-ss", opts.startSeconds.toFixed(3),
    "-t", d.toFixed(3),
    "-i", opts.input,
    ...capInput,
    "-filter_complex", `${video};${audio}`,
    "-map", "[v]", "-map", "[a]",
    "-t", d.toFixed(3),
    "-c:v", "libx264", "-preset", "medium", "-crf", "19", "-profile:v", "high", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "192k", "-ar", "48000",
    "-movflags", "+faststart",
    opts.output,
  ];
}

export interface RunOptions {
  /** Called with the output position in seconds while ffmpeg works (`-progress`). */
  onProgress?: (seconds: number) => void;
  /** Aborting kills the process; `run` then rejects with the signal's reason. */
  signal?: AbortSignal;
}

/** A tool exited non-zero (`exitCode`) or was killed (`signalCode`). */
export class ProcessError extends Error {
  constructor(
    message: string,
    readonly exitCode: number | null,
    readonly signalCode: string | null,
  ) {
    super(message);
    this.name = "ProcessError";
  }
}

export async function run(bin: "ffmpeg" | "ffprobe", args: string[], opts: RunOptions = {}): Promise<{ stdout: string; stderr: string }> {
  opts.signal?.throwIfAborted();
  const progress = bin === "ffmpeg" && opts.onProgress ? ["-progress", "pipe:1", "-nostats"] : [];
  const proc = await spawnTracked(() =>
    Bun.spawn([bin, "-hide_banner", ...progress, ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe", signal: opts.signal, killSignal: "SIGKILL" }),
  );
  const readStdout = async () => {
    if (!opts.onProgress) return new Response(proc.stdout).text();
    const decoder = new TextDecoder();
    let buf = "";
    for await (const chunk of proc.stdout) {
      buf += decoder.decode(chunk, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (line.startsWith("out_time_us=")) {
          const us = Number(line.slice(12));
          if (Number.isFinite(us) && us >= 0) opts.onProgress(us / 1e6);
        }
      }
    }
    return "";
  };
  const [stdout, stderr, code] = await Promise.all([readStdout(), new Response(proc.stderr).text(), proc.exited]);
  opts.signal?.throwIfAborted();
  if (code !== 0) {
    const tail = stderr.trim().split("\n").slice(-5).join(" | ");
    throw new ProcessError(`${bin} ${proc.signalCode ? `killed by ${proc.signalCode}` : `exited ${code}`}: ${tail}`, proc.signalCode ? null : code, proc.signalCode ? String(proc.signalCode) : null);
  }
  return { stdout, stderr };
}

export interface ProbeResult {
  durationSeconds: number;
  /** ffprobe's container names, e.g. "mov,mp4,m4a,3gp,3g2,mj2". */
  formatName: string | null;
  video: { width: number; height: number; fps: string | null; durationSeconds: number | null; codec: string | null; pixFmt: string | null } | null;
  hasAudio: boolean;
  audio: { codec: string | null; sampleRate: number | null; channels: number | null } | null;
  /** The camera's `creation_time` tag (container or video track), as written. */
  creationTime: string | null;
  /** Start timecode tag (container, video or timecode track), e.g. "10:42:13:05". */
  timecode: string | null;
}

export async function probe(input: string): Promise<ProbeResult> {
  type Tags = { creation_time?: string; timecode?: string };
  const out = JSON.parse((await run("ffprobe", probeArgs(input))).stdout) as {
    format?: { duration?: string; format_name?: string; tags?: Tags };
    streams?: {
      codec_type?: string;
      codec_name?: string;
      width?: number;
      height?: number;
      pix_fmt?: string;
      avg_frame_rate?: string;
      duration?: string;
      sample_rate?: string;
      channels?: number;
      tags?: Tags;
    }[];
  };
  const video = out.streams?.find((s) => s.codec_type === "video" && s.width && s.height);
  const audio = out.streams?.find((s) => s.codec_type === "audio");
  const vDur = Number(video?.duration);
  const tag = (k: keyof Tags) => out.format?.tags?.[k] ?? video?.tags?.[k] ?? out.streams?.find((s) => s.tags?.[k])?.tags?.[k] ?? null;
  return {
    durationSeconds: Number(out.format?.duration ?? 0),
    formatName: out.format?.format_name ?? null,
    video: video
      ? {
          width: video.width!,
          height: video.height!,
          fps: video.avg_frame_rate && video.avg_frame_rate !== "0/0" ? video.avg_frame_rate : null,
          durationSeconds: Number.isFinite(vDur) && vDur > 0 ? vDur : null,
          codec: video.codec_name ?? null,
          pixFmt: video.pix_fmt ?? null,
        }
      : null,
    hasAudio: Boolean(audio),
    audio: audio ? { codec: audio.codec_name ?? null, sampleRate: Number(audio.sample_rate) || null, channels: audio.channels ?? null } : null,
    creationTime: tag("creation_time"),
    timecode: tag("timecode"),
  };
}
