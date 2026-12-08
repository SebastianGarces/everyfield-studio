import { homedir } from "node:os";
import { join } from "node:path";
import { spawnTracked } from "../media/children.ts";

/**
 * The caption aligner: wav2vec2 CTC forced alignment (facebook/wav2vec2-base-960h, English) of words we already
 * know to the clip's audio, run by `apps/api/aligner/align.py` in its own Python. Whisper's word times are a
 * guess made while recognising the words: measured on the Dec 6 clips, a median 120–330 ms off mid-phrase even
 * when the clip is heard on its own. Aligning the known words to the audio puts each start on its first letter,
 * a median 20–70 ms from the speech onset on those clips.
 *
 * Install, for this user only (no sudo, nothing global): `bun run --filter @studio/api aligner:setup`. It makes a
 * virtualenv and downloads the model (about 360 MB, once) under `STUDIO_ALIGNER_HOME`, default
 * `~/.cache/everyfield-studio/aligner`. Without it, clips fall back to whisper's times and say so in the log.
 */
export interface Aligner {
  readonly name: string;
  /** Start and end (seconds of the file) of each word in a 16 kHz mono WAV; null for a word it can't place. */
  align(wavPath: string, words: string[], opts?: { signal?: AbortSignal }): Promise<({ startSeconds: number; endSeconds: number } | null)[]>;
}

/** Finds the aligner to use; injected so tests can supply one (or none). */
export type AlignerSource = () => Promise<Aligner | null>;

export const ALIGNER_MODEL = "facebook/wav2vec2-base-960h";
// apps/api/aligner/align.py, from src/clips (dev) or dist (the production bundle).
const SCRIPTS = [join(import.meta.dir, "..", "..", "aligner", "align.py"), join(import.meta.dir, "..", "aligner", "align.py")];

export function alignerHome(env: Record<string, string | undefined> = process.env): string {
  const set = env.STUDIO_ALIGNER_HOME;
  return set ? set.replace(/^~(?=\/|$)/, homedir()) : join(homedir(), ".cache", "everyfield-studio", "aligner");
}

/** The installed aligner, or null when `aligner:setup` has not been run on this computer. */
export async function localAligner(env: Record<string, string | undefined> = process.env): Promise<Aligner | null> {
  const home = alignerHome(env);
  const python = join(home, "venv", "bin", "python");
  let script: string | null = null;
  for (const candidate of SCRIPTS) if (await Bun.file(candidate).exists()) script = candidate;
  if (!script) return null;
  if (!(await Bun.file(python).exists()) || !(await Bun.file(join(home, "hf", "hub", `models--${ALIGNER_MODEL.replace("/", "--")}`, "refs", "main")).exists())) return null;
  return {
    name: `wav2vec2 (${ALIGNER_MODEL.split("/")[1]})`,
    async align(wavPath, words, opts = {}) {
      const proc = await spawnTracked(() =>
        Bun.spawn([python, script!], {
          stdin: new TextEncoder().encode(JSON.stringify({ wav: wavPath, words })),
          stdout: "pipe",
          stderr: "pipe",
          // Offline: the model is already in HF_HOME; a run never reaches the network.
          env: { PATH: env.PATH ?? "", HF_HOME: join(home, "hf"), HF_HUB_OFFLINE: "1", TRANSFORMERS_VERBOSITY: "error", TOKENIZERS_PARALLELISM: "false" },
          signal: opts.signal,
          killSignal: "SIGKILL",
        }),
      );
      const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
      opts.signal?.throwIfAborted();
      if (code !== 0) throw new Error(`aligner exited ${code}: ${err.trim().split("\n").slice(-2).join(" | ")}`);
      const result = JSON.parse(out) as { words: ({ startSeconds: number; endSeconds: number } | null)[] };
      if (result.words.length !== words.length) throw new Error(`aligner returned ${result.words.length} words for ${words.length}`);
      return result.words;
    },
  };
}

/** One startup line saying whether captions are aligned, so a missing install shows in the log. */
export async function describeLocalAligner(env: Record<string, string | undefined> = process.env): Promise<string> {
  const a = await localAligner(env);
  return a
    ? `caption aligner: ${a.name} in ${alignerHome(env)}`
    : `caption aligner: none (run \`bun run --filter @studio/api aligner:setup\` once for word-accurate captions; whisper's times are used until then)`;
}
