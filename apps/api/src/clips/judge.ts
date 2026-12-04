import { CLIP_RULES } from "@studio/shared";
import { existsSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { spawnTracked } from "../media/children.ts";
import { type Candidate, clipTitle, hasProfanity, type PickOptions, pickClips, type Sentence, toSentences, usableWords, windowBounds, type Word } from "./pick.ts";

/**
 * AI judge for clip picking. The judge reads the sermon's transcript as numbered, timed sentences and chooses the
 * 3–5 clips itself: first and last sentence, five rubric scores, a reason and a title. Code then checks every
 * clip (30–60 s, sentence edges, no overlap, no swear words), asks the judge once more with the exact problems,
 * and falls back to the rule-based picker when the judge still fails ("AI judge unavailable").
 *
 * The judge is an adapter. The first one shells out to the local Claude Code CLI (`claude -p`), so it runs on
 * the operator's Claude subscription; an API-backed agent can replace it by implementing `ClipJudge`.
 */

/** One transcript sentence as the judge sees it. Clips start and end on these, so boundaries are exact. */
export interface JudgeSentence {
  id: number;
  startSeconds: number;
  endSeconds: number;
  text: string;
}

export interface JudgeRequest {
  sentences: JudgeSentence[];
  /** Set on the second try: the previous answer and what was wrong with it. */
  retry?: { previous: unknown; problems: string[] };
}

export const RUBRIC_KEYS = ["standalone", "punch", "hook", "ending", "noDanglingReferences"] as const;
export type RubricKey = (typeof RUBRIC_KEYS)[number];

const Score = z.number().int().min(1).max(5);
const ChosenClip = z.strictObject({
  firstSentence: z.number().int(),
  lastSentence: z.number().int(),
  standalone: Score,
  punch: Score,
  hook: Score,
  ending: Score,
  noDanglingReferences: Score,
  reason: z.string().min(1).max(400),
  title: z.string().min(1).max(120),
});
/** What the judge must return. Also sent to the CLI as `--json-schema`, so there is one definition. */
export const JudgeAnswer = z.strictObject({ clips: z.array(ChosenClip) });
export type JudgeAnswer = z.infer<typeof JudgeAnswer>;
// Without "$schema": the Claude CLI's validator rejects zod's draft 2020-12 header ("no schema with key or ref").
export const JUDGE_JSON_SCHEMA = (({ $schema: _, ...rest }) => rest)(z.toJSONSchema(JudgeAnswer));

export interface ClipJudge {
  /** Shown in the job step, e.g. "Claude haiku (local CLI)". */
  readonly name: string;
  /** The judge's raw answer; `chooseClips` validates it. Throws on failure. */
  judge(req: JudgeRequest, opts?: { signal?: AbortSignal }): Promise<unknown>;
}

/** Finds the judge to use; null means the AI judge is turned off. Injected so tests can supply one. */
export type ClipJudgeSource = () => Promise<ClipJudge | null>;

/** A judge failure, with a short reason for the job step ("timed out after 180 s"). */
export class ClipJudgeError extends Error {}

export const JUDGE_RUBRIC = `You choose short vertical clips (Reels/Shorts) from a church sermon. A pastor will post them for people scrolling past who never heard the sermon.

You get the sermon transcript as numbered sentences: [id] start-end seconds, then the text. It comes from speech-to-text, so ignore small transcription slips. Choose the ${CLIP_RULES.minCount} to ${CLIP_RULES.maxCount} best clips. Each clip is a run of whole sentences, from firstSentence to lastSentence (inclusive ids), and must:
- last ${CLIP_RULES.minSeconds} to ${CLIP_RULES.maxSeconds} seconds: (end of lastSentence) minus (start of firstSentence). Aim for about ${CLIP_RULES.idealSeconds}.
- not overlap any other clip.
- contain no profanity (a misheard name can come out as a swear word; skip those sentences).

Score each chosen clip with an integer from 1 (poor) to 5 (excellent):
- standalone: a stranger understands it with no other context.
- punch: emotional or spiritual weight; it moves, convicts, comforts or challenges. Logistics and announcements score 1.
- hook: the first sentence (about 3 seconds) makes someone stop scrolling: a striking question, claim or image. Starting mid-thought ("and so", "that's why") scores 1.
- ending: it lands on a finished, satisfying line instead of trailing off mid-argument.
- noDanglingReferences: no lines that lean on what came before or after ("as I said earlier", "this guy", "those three things"). 5 = none.

For each clip also write:
- reason: one sentence (under 25 words) a pastor would read: why this moment works.
- title: a short post title (3-8 words), true to what is said, no hashtags, no emoji, no quotes.

Choose the moments that would make the strongest standalone posts. Judge only what the transcript says.`;

/** The text sent after the rubric: one line per sentence, then (on a retry) what to fix. */
export function judgePrompt(req: JudgeRequest): string {
  const lines = req.sentences.map((s) => `[${s.id}] ${s.startSeconds.toFixed(1)}-${s.endSeconds.toFixed(1)} ${s.text}`).join("\n");
  let prompt = `<transcript>\n${lines}\n</transcript>\n\nChoose ${CLIP_RULES.minCount}-${CLIP_RULES.maxCount} clips.`;
  if (req.retry) {
    prompt += `\n\nYour previous answer was:\n${JSON.stringify(req.retry.previous)}\n\nIt had these problems:\n${req.retry.problems.map((p) => `- ${p}`).join("\n")}\n\nAnswer again with every clip fixed.`;
  }
  return prompt;
}

/** A picked clip, with the title and reason the pastor sees. */
export interface ClipPick extends Candidate {
  title: string;
  /** One line shown under the clip. */
  why: string | null;
  /** The judge's rubric scores and their total (5–25); null for rule picks. */
  judgment: { scores: Record<RubricKey, number>; total: number } | null;
}

/**
 * Checks the judge's answer against the transcript. Returns the clips that pass and one plain problem per
 * failure, phrased so the judge can fix it on the retry.
 */
export function validateAnswer(raw: unknown, sentences: Sentence[], opts: PickOptions = {}): { picks: ClipPick[]; problems: string[] } {
  const parsed = JudgeAnswer.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { picks: [], problems: [`The answer did not match the JSON schema (${issue?.path.join(".") || "root"}: ${issue?.message}).`] };
  }
  const min = opts.minSeconds ?? CLIP_RULES.minSeconds;
  const max = opts.maxSeconds ?? CLIP_RULES.maxSeconds;
  const lo = opts.withinStartSeconds ?? -Infinity;
  const hi = opts.withinEndSeconds ?? Infinity;
  const problems: string[] = [];
  const ok: ClipPick[] = [];
  const { clips } = parsed.data;
  if (clips.length > CLIP_RULES.maxCount) problems.push(`You chose ${clips.length} clips; choose at most ${CLIP_RULES.maxCount}.`);
  for (const c of clips.slice(0, CLIP_RULES.maxCount)) {
    const label = `Clip [${c.firstSentence}]-[${c.lastSentence}]`;
    const i = c.firstSentence;
    const j = c.lastSentence;
    if (!sentences[i] || !sentences[j]) {
      problems.push(`${label} uses a sentence id that does not exist (ids run 0-${sentences.length - 1}).`);
      continue;
    }
    if (j < i) {
      problems.push(`${label} ends before it starts.`);
      continue;
    }
    // Ids are sentence edges, so the cut is on a boundary by construction; windowBounds adds the breath padding.
    const { startSeconds, endSeconds } = windowBounds(sentences, i, j, lo, hi);
    const length = endSeconds - startSeconds;
    if (length < min || length > max) {
      problems.push(`${label} is ${Math.round(length)} s long; it must be ${min}-${max} s.`);
      continue;
    }
    const run = sentences.slice(i, j + 1);
    const words = run.flatMap((s) => s.words);
    if (hasProfanity(words)) {
      problems.push(`${label} contains a word that would show as profanity in the captions; choose other sentences.`);
      continue;
    }
    const clash = ok.find((x) => startSeconds < x.endSeconds && endSeconds > x.startSeconds);
    if (clash) {
      problems.push(`${label} overlaps the clip "${clash.title}"; clips must not overlap.`);
      continue;
    }
    const scores = { standalone: c.standalone, punch: c.punch, hook: c.hook, ending: c.ending, noDanglingReferences: c.noDanglingReferences };
    const total = RUBRIC_KEYS.reduce((sum, k) => sum + scores[k], 0);
    const title = oneLine(c.title.replace(/#\w+/g, ""), 80).replace(/^["'“”‘’]+|["'“”‘’]+$/g, "").trim() || clipTitle(run[0]!.text);
    ok.push({
      startSeconds,
      endSeconds,
      words,
      score: total,
      reasons: [],
      openingLine: run[0]!.text,
      title,
      why: oneLine(c.reason, 200),
      judgment: { scores, total },
    });
  }
  return { picks: ok.sort((a, b) => a.startSeconds - b.startSeconds), problems };
}

export interface ChooseResult {
  picks: ClipPick[];
  /** "judge": chosen by the AI judge; "rules": the rule-based picks (judge off or failed). */
  by: "judge" | "rules";
  /** For the job step, e.g. "AI judge unavailable (timed out after 180 s)". Null when the judge is off. */
  note: string | null;
  /** How many times the judge was asked (0–2). */
  attempts: number;
  /** Problems with each answer the judge gave, for logs and the eval script. */
  problems: string[][];
}

/**
 * Let the judge choose; check its clips; on problems ask once more with them listed; then fall back to the rule
 * picker. A worker shutdown (`signal` aborted) is rethrown, never treated as a judge failure.
 */
export async function chooseClips(
  words: Word[],
  judge: ClipJudge | null,
  opts: PickOptions & { signal?: AbortSignal; onError?: (err: unknown) => void } = {},
): Promise<ChooseResult> {
  const { signal, onError, ...pick } = opts;
  const rules = (note: string | null, attempts: number, problems: string[][]): ChooseResult => ({ picks: rulePicks(words, pick), by: "rules", note, attempts, problems });
  if (!judge) return rules(null, 0, []);
  const sentences = toSentences(usableWords(words, pick), pick.maxSentenceSeconds);
  if (sentences.length === 0) return rules(null, 0, []);
  const req: JudgeRequest = { sentences: sentences.map((s, id) => ({ id, startSeconds: s.startSeconds, endSeconds: s.endSeconds, text: s.text })) };
  // A sermon too short for 3 clips (the rule picker finds fewer) only needs as many as fit.
  const need = Math.max(1, Math.min(CLIP_RULES.minCount, pickClips(words, pick).length));
  const problems: string[][] = [];
  let previous: unknown = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    let raw: unknown;
    try {
      raw = await judge.judge(attempt === 1 ? req : { ...req, retry: { previous, problems: problems.at(-1)! } }, { signal });
    } catch (err) {
      signal?.throwIfAborted();
      onError?.(err);
      return rules(`AI judge unavailable (${err instanceof ClipJudgeError ? err.message : "it failed unexpectedly"}), so the rules picked`, attempt, problems);
    }
    const checked = validateAnswer(raw, sentences, pick);
    if (checked.problems.length === 0 && checked.picks.length >= need) {
      return { picks: checked.picks, by: "judge", note: `chosen by AI judge, ${judge.name}${attempt > 1 ? " on its second try" : ""}`, attempts: attempt, problems };
    }
    const found = checked.picks.length < need ? [...checked.problems, `Only ${checked.picks.length} valid clips; choose at least ${need}.`] : checked.problems;
    problems.push(found);
    previous = raw;
  }
  return rules(`AI judge unavailable (${oneLine(problems.at(-1)![0]!, 120)}), so the rules picked`, 2, problems);
}

/** Today's picks: the rule-based picker, with titles from the opening line. */
export function rulePicks(words: Word[], opts: PickOptions = {}): ClipPick[] {
  return pickClips(words, opts).map((c) => ({ ...c, title: clipTitle(c.openingLine), why: c.reasons.join(", ") || null, judgment: null }));
}

/**
 * The CLI's `--output-format json` envelope: `structured_output` holds the answer when `--json-schema` is used.
 * An older CLI only puts it in `result` as text, so that is parsed as a fallback.
 */
const Envelope = z.object({
  type: z.literal("result"),
  subtype: z.string(),
  is_error: z.boolean(),
  result: z.string().optional(),
  structured_output: z.unknown().optional(),
});

export function parseCliOutput(stdout: string): unknown {
  let json: unknown;
  try {
    json = JSON.parse(stdout);
  } catch {
    throw new ClipJudgeError("the Claude CLI did not print JSON");
  }
  const env = Envelope.safeParse(json);
  if (!env.success) throw new ClipJudgeError("the Claude CLI printed an unexpected result");
  const { is_error, subtype, result, structured_output } = env.data;
  if (is_error || subtype !== "success") throw new ClipJudgeError(`the Claude CLI reported an error (${subtype}${result ? `: ${oneLine(result, 120)}` : ""})`);
  if (structured_output !== undefined && structured_output !== null) return structured_output;
  try {
    return JSON.parse((result ?? "").replace(/^```(?:json)?\s*|\s*```$/g, ""));
  } catch {
    throw new ClipJudgeError("the Claude CLI's answer was not JSON");
  }
}

export interface ClaudeCliOptions {
  bin: string;
  /** A small, fast model by default. */
  model?: string;
  timeoutMs?: number;
}

/**
 * Judge via the local Claude Code CLI: `claude -p --output-format json --json-schema … --tools ""`.
 *
 * - No tools, no MCP servers, no saved session; run from the temp folder so no project instructions load.
 * - `ANTHROPIC_API_KEY` is removed from the child's environment, so it always uses the signed-in subscription
 *   and never bills the API.
 * - Started through `spawnTracked` with the job's signal: a worker shutdown kills it like ffmpeg.
 */
export function claudeCliJudge(opts: ClaudeCliOptions): ClipJudge {
  const model = opts.model ?? "haiku";
  const timeoutMs = opts.timeoutMs ?? 180_000;
  return {
    name: `Claude ${model} (local CLI)`,
    async judge(req, { signal } = {}) {
      if (!existsSync(opts.bin)) throw new ClipJudgeError("the Claude Code CLI is not installed");
      const timeout = AbortSignal.timeout(timeoutMs);
      const both = signal ? AbortSignal.any([signal, timeout]) : timeout;
      const { ANTHROPIC_API_KEY: _drop, ...childEnv } = process.env;
      const args = [
        opts.bin, "-p",
        "--output-format", "json",
        "--model", model,
        "--tools", "",
        "--strict-mcp-config",
        "--no-session-persistence",
        "--system-prompt", JUDGE_RUBRIC,
        "--json-schema", JSON.stringify(JUDGE_JSON_SCHEMA),
      ];
      let proc;
      try {
        proc = await spawnTracked(() =>
          Bun.spawn(args, {
            cwd: tmpdir(),
            env: childEnv,
            stdin: new Blob([judgePrompt(req)]),
            stdout: "pipe",
            stderr: "pipe",
            signal: both,
            killSignal: "SIGKILL",
          }),
        );
      } catch (err) {
        throw new ClipJudgeError(`the Claude CLI did not start (${err instanceof Error ? err.message : String(err)})`);
      }
      // Raced with the abort: a killed CLI's own children can hold its stdout open, so reading it may never end.
      const output = await Promise.race([
        Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]),
        new Promise<null>((resolve) => (both.aborted ? resolve(null) : both.addEventListener("abort", () => resolve(null), { once: true }))),
      ]);
      signal?.throwIfAborted(); // worker shutdown: not a judge failure, the job is handed back
      if (!output || timeout.aborted) throw new ClipJudgeError(`timed out after ${Math.round(timeoutMs / 1000)} s`);
      const [stdout, stderr, code] = output;
      if (code !== 0) {
        const why = oneLine(stderr || stdout, 160);
        throw new ClipJudgeError(`the Claude CLI exited ${code}${why ? ` (${why})` : ""}`);
      }
      return parseCliOutput(stdout);
    },
  };
}

/**
 * The judge this machine runs. Off unless `STUDIO_CLIP_JUDGE=claude`, so tests and machines without Claude Code
 * never spawn it. The CLI is `STUDIO_CLAUDE_BIN`, else `claude` on PATH, else `~/.local/bin/claude`; a missing
 * CLI still returns a judge, whose failure shows as "AI judge unavailable".
 */
export async function localClipJudge(env: Record<string, string | undefined> = process.env): Promise<ClipJudge | null> {
  if (env.STUDIO_CLIP_JUDGE !== "claude") return null;
  const bin = env.STUDIO_CLAUDE_BIN || Bun.which("claude") || join(homedir(), ".local", "bin", "claude");
  const timeout = Number(env.STUDIO_CLIP_JUDGE_TIMEOUT_SECONDS);
  return claudeCliJudge({ bin, model: env.STUDIO_CLIP_JUDGE_MODEL || "haiku", timeoutMs: timeout > 0 ? timeout * 1000 : undefined });
}

const oneLine = (s: string, max: number) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};
