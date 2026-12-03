import { REEL_ASPECT } from "@studio/shared";

/** Pure ffmpeg/ffprobe argument builders (unit-tested) plus a thin runner. */

export function probeArgs(input: string): string[] {
  return ["-v", "error", "-show_entries", "format=duration:stream=codec_type,width,height", "-of", "json", input];
}

const NORMALIZE = "scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30";

/**
 * Master edit: [opening bumper] + sermon + [closing bumper], each normalized to 1080p30 + 48k stereo,
 * joined with the concat filter, loudness-normalized for consistent volume.
 */
export function autoEditArgs(parts: string[], output: string): string[] {
  if (parts.length === 0) throw new Error("autoEditArgs: no inputs");
  const inputs = parts.flatMap((p) => ["-i", p]);
  const chains = parts
    .map((_, i) => `[${i}:v:0]${NORMALIZE}[v${i}];[${i}:a:0]aresample=48000,aformat=channel_layouts=stereo[a${i}]`)
    .join(";");
  const concatInputs = parts.map((_, i) => `[v${i}][a${i}]`).join("");
  const filter = `${chains};${concatInputs}concat=n=${parts.length}:v=1:a=1[vc][ac];[ac]loudnorm=I=-16:TP=-1.5:LRA=11[ao]`;
  return [
    "-y", ...inputs,
    "-filter_complex", filter,
    "-map", "[vc]", "-map", "[ao]",
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "192k",
    "-movflags", "+faststart",
    output,
  ];
}

/** Podcast audio: mono-friendly 128k MP3 from the master edit. */
export function podcastAudioArgs(input: string, output: string): string[] {
  return ["-y", "-i", input, "-vn", "-ac", "2", "-ar", "44100", "-c:a", "libmp3lame", "-b:a", "128k", output];
}

/** 9:16 vertical reel: cut [start,end), scale to cover 1080x1920 and center-crop. */
export function reelArgs(input: string, output: string, startSeconds: number, endSeconds: number): string[] {
  const { width, height } = REEL_ASPECT;
  return [
    "-y",
    "-ss", startSeconds.toFixed(3),
    "-i", input,
    "-t", (endSeconds - startSeconds).toFixed(3),
    "-vf", `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},setsar=1`,
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "160k",
    "-movflags", "+faststart",
    output,
  ];
}

export async function run(bin: "ffmpeg" | "ffprobe", args: string[]): Promise<string> {
  const proc = Bun.spawn([bin, "-hide_banner", ...args], { stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) throw new Error(`${bin} exited ${code}: ${stderr.trim().split("\n").slice(-5).join(" | ")}`);
  return stdout;
}

export interface ProbeResult {
  durationSeconds: number;
  video: { width: number; height: number } | null;
  hasAudio: boolean;
}

export async function probe(input: string): Promise<ProbeResult> {
  const out = JSON.parse(await run("ffprobe", probeArgs(input))) as {
    format?: { duration?: string };
    streams?: { codec_type?: string; width?: number; height?: number }[];
  };
  const video = out.streams?.find((s) => s.codec_type === "video");
  return {
    durationSeconds: Number(out.format?.duration ?? 0),
    video: video?.width && video.height ? { width: video.width, height: video.height } : null,
    hasAudio: Boolean(out.streams?.some((s) => s.codec_type === "audio")),
  };
}
