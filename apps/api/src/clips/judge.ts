import { CLIP_RULES, formatClipLength } from "@studio/shared";
import { z } from "zod";
import { type AiModel, failureReason, jsonSchemaOf, oneLine } from "../ai/model.ts";
import {
  type Candidate,
  clipTitle,
  hasProfanity,
  type PickOptions,
  pickClips,
  type Sentence,
  snapToSentences,
  toSentences,
  usableWords,
  windowBounds,
  type Word,
} from "./pick.ts";

/**
 * AI judge for clip picking. The judge reads the sermon's transcript as numbered, timed sentences and chooses the
 * 3–5 clips itself: first and last sentence, five rubric scores, a reason and a title. It chooses by complete idea
 * (setup and payoff), not by length. Code then puts every clip on whole sentences (`snapToSentences`: a clip never
 * ends mid-sentence), checks it (30 s–3:00, no overlap, no swear words), asks the judge once more with the exact problems,
 * and falls back to the rule-based picker when the judge still fails ("AI judge unavailable").
 *
 * `ClipJudge` is the seam: `clipJudge(model)` builds one on any `AiModel` (Codex or Claude Code, see
 * `ai/model.ts`); an agent with its own tools could implement `ClipJudge` directly.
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
export const JUDGE_JSON_SCHEMA = jsonSchemaOf(JudgeAnswer);

export interface ClipJudge {
  /** Shown in the job step, e.g. "Claude haiku (local CLI)". */
  readonly name: string;
  /** The judge's raw answer; `chooseClips` validates it. Throws on failure. */
  judge(req: JudgeRequest, opts?: { signal?: AbortSignal }): Promise<unknown>;
}

export const JUDGE_RUBRIC = `You choose short vertical clips (Reels/Shorts) from a church sermon. A pastor will post them for people scrolling past who never heard the sermon.

You get the sermon transcript as numbered sentences: [id] start-end seconds, then the text. It comes from speech-to-text, so ignore small transcription slips. Choose the ${CLIP_RULES.minCount} to ${CLIP_RULES.maxCount} best clips. Each clip is a run of whole sentences, from firstSentence to lastSentence (inclusive ids).

Choose each clip by its idea, not its length. A clip is one complete idea: a clear setup (what the listener needs to follow it) and its payoff (the point, the turn, the line that lands). Find the moment where the idea is finished and end there, on a finished sentence. Never stop a clip early because it is getting long, and never leave out a strong moment because it takes longer to tell: a clip that is cut off before its point is worse than a long one.

Each clip must:
- last ${CLIP_RULES.minSeconds} seconds to ${formatClipLength(CLIP_RULES.maxSeconds)} (${CLIP_RULES.maxSeconds} seconds): (end of lastSentence) minus (start of firstSentence). Most strong clips run ${CLIP_RULES.typicalMinSeconds} to ${CLIP_RULES.typicalMaxSeconds} seconds; go longer whenever the idea needs it.
- start where a sentence starts and end where one ends: lastSentence ends in a full stop, question mark or exclamation mark. A transcript line with none is the middle of a sentence; continue to the line that finishes it.
- not overlap any other clip.
- contain no profanity (a misheard name can come out as a swear word; skip those sentences).

Score each chosen clip with an integer from 1 (poor) to 5 (excellent):
- standalone: a stranger understands it with no other context.
- punch: emotional or spiritual weight; it moves, convicts, comforts or challenges. Logistics and announcements score 1.
- hook: the first sentence (about 3 seconds) makes someone stop scrolling: a striking question, claim or image. Starting mid-thought ("and so", "that's why") scores 1.
- ending: it lands on the payoff, a finished, satisfying line, instead of trailing off mid-argument or stopping before the point is made.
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
    const chosen = windowBounds(sentences, i, j, lo, hi);
    const chosenLength = chosen.endSeconds - chosen.startSeconds;
    if (chosenLength < min || chosenLength > max) {
      problems.push(`${label} is ${Math.round(chosenLength)} s long; it must be ${min}-${max} s.`);
      continue;
    }
    // Lines are cut at pauses too, so a chosen edge can be mid-sentence: move it to where the sentence starts or
    // finishes. windowBounds adds the breath padding.
    const snapped = snapToSentences(sentences, i, j, { minSeconds: min, maxSeconds: max, lo, hi });
    if (!snapped) {
      problems.push(`${label} starts or ends mid-sentence and no whole-sentence clip of ${min}-${max} s fits there; end it on a line that finishes a sentence.`);
      continue;
    }
    const { startSeconds, endSeconds } = windowBounds(sentences, snapped.i, snapped.j, lo, hi);
    const run = sentences.slice(snapped.i, snapped.j + 1);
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
      return rules(`AI judge unavailable (${failureReason(err)}), so the rules picked`, attempt, problems);
    }
    // Cancellation can arrive while metered() records a completed answer.
    signal?.throwIfAborted();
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

/** The clip judge on top of a language model: the rubric as system prompt, the transcript as prompt. */
export function clipJudge(model: AiModel): ClipJudge {
  return {
    name: model.name,
    judge: (req, opts) => model.generate({ feature: "clip_judge", system: JUDGE_RUBRIC, prompt: judgePrompt(req), schema: JUDGE_JSON_SCHEMA }, opts),
  };
}
