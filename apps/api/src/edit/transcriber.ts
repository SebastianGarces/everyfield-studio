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
  /**
   * false: each 30 s window is decoded on its own (`-mc 0`). On a full service, carried context let a sung line
   * repeat for 48 minutes over everything after it (base.en, seen twice on real recordings); sermon boundaries
   * must not depend on that. Captions keep the default.
   */
  carryContext?: boolean;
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
 * whisper.cpp (`brew install whisper-cpp`). Enabled when `whisper-cli` is on PATH and a ggml model is found
 * (see `whisperModelPath`), e.g. `ggml-small.en.bin`.
 */
export function whisperCpp(bin: string, model: string): Transcriber {
  return {
    name: `whisper.cpp (${model.split("/").at(-1)})`,
    async transcribe(wavPath, range, workDir, opts = {}) {
      const { signal } = opts;
      const words = opts.granularity === "word";
      const noContext = opts.carryContext === false;
      const tag = `${Math.round(range.startSeconds)}-${Math.round(range.endSeconds)}${words ? "-words" : ""}${noContext ? "-mc0" : ""}`;
      const clip = join(workDir, `transcribe-${tag}.wav`);
      const outPrefix = join(workDir, `transcribe-${tag}`);
      await run("ffmpeg", extractAudioArgs(wavPath, clip, range), { signal });
      // -ml 1 -sow: one segment per word, split on word boundaries, so punctuation stays on its word.
      // No -dtw: measured on real sermon audio (base.en, whisper.cpp 1.9), these word starts sit a median 0.09 s
      // from the speech onset and DTW's 0.25 s, always late. DTW also needs -nfa and -ojf to have any effect.
      const wordArgs = [...(words ? ["-ml", "1", "-sow"] : []), ...(noContext ? ["-mc", "0"] : [])];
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

/** Model files the default folder is searched for, best first (small.en is more accurate, base.en is faster). */
export const DEFAULT_WHISPER_MODELS = ["ggml-small.en.bin", "ggml-base.en.bin", "ggml-small.bin", "ggml-base.bin"];

/**
 * The ggml model to use: `STUDIO_WHISPER_MODEL` (a leading `~` is the home folder), else the first of
 * DEFAULT_WHISPER_MODELS in `~/models/whisper`. The default keeps speech-to-text working when the app is
 * restarted from a shell that never exported the variable. Not under `bun test` unless set, so tests never run
 * a real model by accident.
 */
export async function whisperModelPath(env: Record<string, string | undefined> = process.env): Promise<string | null> {
  const home = env.HOME;
  const configured = env.STUDIO_WHISPER_MODEL?.trim();
  if (configured) {
    const path = home && (configured === "~" || configured.startsWith("~/")) ? join(home, configured.slice(1)) : configured;
    return (await Bun.file(path).exists()) ? path : null;
  }
  if (env.NODE_ENV === "test" || !home) return null;
  for (const name of DEFAULT_WHISPER_MODELS) {
    const path = join(home, "models", "whisper", name);
    if (await Bun.file(path).exists()) return path;
  }
  return null;
}

/** The transcriber this machine can run, or null (boundaries then come from audio alone). */
export async function localTranscriber(env: Record<string, string | undefined> = process.env): Promise<Transcriber | null> {
  if (env.STUDIO_TRANSCRIBER === "none") return null;
  const bin = Bun.which("whisper-cli", env.PATH ? { PATH: env.PATH } : undefined);
  const model = bin ? await whisperModelPath(env) : null;
  return bin && model ? whisperCpp(bin, model) : null;
}

/** One startup line saying which speech-to-text runs, so a missing model shows in the log, not first in the UI. */
export async function describeLocalTranscriber(env: Record<string, string | undefined> = process.env): Promise<string> {
  const t = await localTranscriber(env);
  if (t) return `speech-to-text: ${t.name}`;
  if (env.STUDIO_TRANSCRIBER === "none") return "speech-to-text: off (STUDIO_TRANSCRIBER=none)";
  if (!Bun.which("whisper-cli", env.PATH ? { PATH: env.PATH } : undefined)) return "speech-to-text: none (whisper-cli is not on PATH; clips are off)";
  return env.STUDIO_WHISPER_MODEL
    ? "speech-to-text: none (STUDIO_WHISPER_MODEL names no file; clips are off)"
    : "speech-to-text: none (set STUDIO_WHISPER_MODEL or put a ggml model in ~/models/whisper; clips are off)";
}
