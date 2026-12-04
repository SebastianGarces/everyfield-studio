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

export interface TranscribeOptions {
  /** Aborted when the worker shuts down: the child process is killed with it. */
  signal?: AbortSignal;
  /** "word": one segment per word with its own timing (captions need it). Default "segment". */
  granularity?: "segment" | "word";
}

export interface Transcriber {
  readonly name: string;
  /** Transcribe [startSeconds, endSeconds] of a 16 kHz WAV. Times in the result are seconds of the whole file. */
  transcribe(
    wavPath: string,
    range: { startSeconds: number; endSeconds: number },
    workDir: string,
    opts?: TranscribeOptions,
  ): Promise<TranscriptSegment[]>;
}

/**
 * Whisper copies the style of the text before it. Without a punctuated prompt it sometimes transcribes a whole
 * sermon in lower case with no full stops (seen on real footage: 0 sentence ends in 2:52), which leaves clips
 * no sentence edges to start and end on. A short punctuated sentence keeps capitals and full stops. It carries no
 * content words: a prompt that said "chapter one, verse one" leaked those words into a real transcript.
 */
export const STYLE_PROMPT = "Good morning, everyone. Let's open God's Word together.";

/**
 * whisper.cpp (`brew install whisper-cpp`). Enabled when `whisper-cli` is on PATH and `STUDIO_WHISPER_MODEL`
 * points at a ggml model file, e.g. `ggml-small.en.bin`.
 */
export function whisperCpp(bin: string, model: string): Transcriber {
  return {
    name: `whisper.cpp (${model.split("/").at(-1)})`,
    async transcribe(wavPath, range, workDir, opts = {}) {
      const { signal } = opts;
      const words = opts.granularity === "word";
      const tag = `${Math.round(range.startSeconds)}-${Math.round(range.endSeconds)}${words ? "-words" : ""}`;
      const clip = join(workDir, `transcribe-${tag}.wav`);
      const outPrefix = join(workDir, `transcribe-${tag}`);
      await run("ffmpeg", extractAudioArgs(wavPath, clip, range), { signal });
      // -ml 1 -sow: one segment per word, split on word boundaries, so punctuation stays on its word.
      // -dtw: word times aligned on the model's attention, so captions land on the word, not 0.2–0.8 s off.
      const dtw = dtwPreset(model);
      const wordArgs = words ? ["-ml", "1", "-sow", ...(dtw ? ["-dtw", dtw] : [])] : [];
      const proc = await spawnTracked(() =>
        Bun.spawn([bin, "-m", model, "-f", clip, "-oj", "-of", outPrefix, "-np", "--prompt", STYLE_PROMPT, ...wordArgs], {
          stdin: "ignore",
          stdout: "ignore",
          stderr: "pipe",
          signal,
          killSignal: "SIGKILL",
        }),
      );
      const [stderr, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
      signal?.throwIfAborted();
      if (code !== 0) throw new Error(`whisper-cli exited ${code}: ${stderr.trim().split("\n").slice(-3).join(" | ")}`);
      return parseWhisperCppJson(await Bun.file(`${outPrefix}.json`).json(), range.startSeconds);
    },
  };
}

/**
 * The whisper.cpp `-dtw` preset for a ggml model file: `ggml-base.en.bin` → `base.en`,
 * `ggml-large-v3-turbo-q5_0.bin` → `large.v3.turbo`. Null when the name isn't one whisper.cpp knows.
 */
export function dtwPreset(modelPath: string): string | null {
  const m = /ggml-(tiny|base|small|medium|large)((?:\.en)?)(?:-(v[123]))?(-turbo)?(?:-q\d_\d)?\.bin$/.exec(modelPath.split("/").at(-1) ?? "");
  if (!m) return null;
  const [, size, en, version, turbo] = m;
  if (size === "large") return version ? `large.${version}${turbo ? ".turbo" : ""}` : null;
  return `${size}${en}`;
}

/** whisper.cpp `-oj` output: `transcription[].offsets.{from,to}` in milliseconds of the clip. */
export function parseWhisperCppJson(json: unknown, offsetSeconds: number): TranscriptSegment[] {
  const items = (json as { transcription?: { offsets?: { from?: number; to?: number }; text?: string }[] }).transcription ?? [];
  return items
    .filter((t) => typeof t.offsets?.from === "number" && typeof t.offsets?.to === "number" && t.text?.trim())
    // Non-speech markers such as [BLANK_AUDIO], (music) or [Music] are not words.
    .filter((t) => !/^[[(].*[\])]$/.test(t.text!.trim()))
    .map((t) => ({
      startSeconds: offsetSeconds + t.offsets!.from! / 1000,
      endSeconds: offsetSeconds + t.offsets!.to! / 1000,
      text: t.text!.trim(),
    }));
}

/** Finds the transcriber to use; injected so tests can supply one. */
export type TranscriberSource = () => Promise<Transcriber | null>;

/** The transcriber this machine can run, or null (boundaries then come from audio alone). */
export async function localTranscriber(env: Record<string, string | undefined> = process.env): Promise<Transcriber | null> {
  if (env.STUDIO_TRANSCRIBER === "none") return null;
  const bin = Bun.which("whisper-cli");
  const model = env.STUDIO_WHISPER_MODEL;
  if (bin && model && (await Bun.file(model).exists())) return whisperCpp(bin, model);
  return null;
}
