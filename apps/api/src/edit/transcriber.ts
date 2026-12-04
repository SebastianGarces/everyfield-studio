import { join } from "node:path";
import { spawnTracked } from "../media/children.ts";
import { extractAudioArgs, run } from "../media/ffmpeg.ts";

/**
 * Speech-to-text, used only to refine sermon boundaries. Local only: no adapter calls a paid API, and none
 * reads `.env` itself; configuration arrives through the process environment the operator sets.
 */
export interface TranscriptSegment {
  startSeconds: number;
  endSeconds: number;
  text: string;
}

export interface Transcriber {
  readonly name: string;
  /** Transcribe [startSeconds, endSeconds] of a 16 kHz WAV. Times in the result are seconds of the whole file. */
  transcribe(
    wavPath: string,
    range: { startSeconds: number; endSeconds: number },
    workDir: string,
    signal?: AbortSignal,
  ): Promise<TranscriptSegment[]>;
}

/**
 * whisper.cpp (`brew install whisper-cpp`). Enabled when `whisper-cli` is on PATH and `STUDIO_WHISPER_MODEL`
 * points at a ggml model file, e.g. `ggml-small.en.bin`.
 */
export function whisperCpp(bin: string, model: string): Transcriber {
  return {
    name: `whisper.cpp (${model.split("/").at(-1)})`,
    async transcribe(wavPath, range, workDir, signal) {
      const tag = `${Math.round(range.startSeconds)}-${Math.round(range.endSeconds)}`;
      const clip = join(workDir, `transcribe-${tag}.wav`);
      const outPrefix = join(workDir, `transcribe-${tag}`);
      await run("ffmpeg", extractAudioArgs(wavPath, clip, range), { signal });
      const proc = await spawnTracked(() =>
        Bun.spawn([bin, "-m", model, "-f", clip, "-oj", "-of", outPrefix, "-np"], { stdin: "ignore", stdout: "ignore", stderr: "pipe", signal, killSignal: "SIGKILL" }),
      );
      const [stderr, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
      signal?.throwIfAborted();
      if (code !== 0) throw new Error(`whisper-cli exited ${code}: ${stderr.trim().split("\n").slice(-3).join(" | ")}`);
      return parseWhisperCppJson(await Bun.file(`${outPrefix}.json`).json(), range.startSeconds);
    },
  };
}

/** whisper.cpp `-oj` output: `transcription[].offsets.{from,to}` in milliseconds of the clip. */
export function parseWhisperCppJson(json: unknown, offsetSeconds: number): TranscriptSegment[] {
  const items = (json as { transcription?: { offsets?: { from?: number; to?: number }; text?: string }[] }).transcription ?? [];
  return items
    .filter((t) => typeof t.offsets?.from === "number" && typeof t.offsets?.to === "number" && t.text?.trim())
    .map((t) => ({
      startSeconds: offsetSeconds + t.offsets!.from! / 1000,
      endSeconds: offsetSeconds + t.offsets!.to! / 1000,
      text: t.text!.trim(),
    }));
}

/** The transcriber this machine can run, or null (boundaries then come from audio alone). */
export async function localTranscriber(env: Record<string, string | undefined> = process.env): Promise<Transcriber | null> {
  if (env.STUDIO_TRANSCRIBER === "none") return null;
  const bin = Bun.which("whisper-cli");
  const model = env.STUDIO_WHISPER_MODEL;
  if (bin && model && (await Bun.file(model).exists())) return whisperCpp(bin, model);
  return null;
}
