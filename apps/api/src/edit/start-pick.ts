import type { StartChoice, StartPick } from "@studio/shared";
import { z } from "zod";
import { type AiModel, failureReason, jsonSchemaOf, oneLine } from "../ai/model.ts";
import { type Sentence, sentencesFromWords, sentenceStart } from "./boundaries.ts";
import type { TranscriptSegment } from "./transcriber.ts";

/**
 * Where the message starts (#38). The audio and voice passes find where the speaking after the worship starts, but
 * the welcome, announcements, an offering or an interview often come first in the preacher's own voice (on one
 * real service: twelve minutes of them). A language model reads the first part of the transcript as numbered
 * sentences and names the sentence the message begins on, plus two or three other likely starts. A scripture cue
 * ("turn to Micah", "open your Bibles") is a strong hint to it, not a rule: not every pastor says one.
 *
 * Code checks the answer and puts the start at the beginning of the chosen sentence. When the model is not sure, or
 * there is no model or no usable answer, the start stays where the audio put it, marked low confidence: the preview
 * then asks the pastor to check it and offers the model's choice and the scripture cues as the other choices.
 */

/** How much of the sermon the pick reads: the first 20 minutes, at most half of it. */
const WINDOW_SECONDS = 1200;
const WINDOW_SHARE = 0.5;
/** Choices closer together than this are one choice. */
const SAME_CHOICE_SECONDS = 10;
const MAX_ALTERNATES = 3;

/**
 * Invitations to open the Bible: the usual handoff from the welcome to the message ("All right, grab a copy of God's
 * word, turn to Micah."). Each sentence that has one is marked for the model as a strong hint, not a rule. A welcome
 * line like "as we open God's Word together" is not one: it names the Bible without asking anyone to open it.
 */
const SCRIPTURE_CUES = [
  String.raw`grab (a|your) (copy of )?(god'?s word|(the )?bibles?|scriptures?)`,
  String.raw`(take|get|pull) (out )?(a|your) (copy of )?(god'?s word|bibles?)`,
  String.raw`(open|turn) (up )?(your|our) bibles?`,
  String.raw`open (it )?up to`,
  String.raw`turn (with me )?(over )?(to|in your bibles?)`,
  String.raw`if you (have|'ve got|got|brought) (a|your) (copy of )?(god'?s word|bibles?)`,
  String.raw`find your place`,
  String.raw`(let'?s|we'?re going to|we'?re gonna) (read|look at) (from )?(the )?(book of |chapter |verse |psalms? |[a-z]+ chapter)`,
  String.raw`read (along )?with me`,
  String.raw`our (text|scripture|passage) (today|this morning|this evening|this week)`,
];
const SCRIPTURE_CUE = new RegExp(`\\b(${SCRIPTURE_CUES.join("|")})`, "i");

/** True when a transcript sentence invites the room to open the Bible. */
export const hasScriptureCue = (sentence: string) => SCRIPTURE_CUE.test(sentence.replace(/[’‘]/g, "'"));

const Answer = z.strictObject({
  startSentence: z.number().int(),
  confidence: z.enum(["high", "low"]),
  reason: z.string().min(1).max(300),
  alternates: z.array(z.strictObject({ sentence: z.number().int(), label: z.string().min(1).max(60) })).max(MAX_ALTERNATES),
});
export const START_JSON_SCHEMA = jsonSchemaOf(Answer);

export const START_SYSTEM = `You find where the sermon (the message) begins in a church service. You get the transcript from where the speaking after the worship songs starts, as numbered sentences: [id] minutes:seconds, then the text. It comes from speech-to-text, so ignore small slips.

Before the message there may be a welcome, announcements, an offering, an interview, a video, a baptism or a prayer for the service, often by the same preacher. The message begins where he turns to the teaching itself: usually an invitation to open the Bible ("turn to Micah", "open your Bibles to", "grab a copy of God's word"), the reading of the text, the sermon's title or series, or a story that opens the teaching. Sentences marked "(scripture cue)" invite the room to open the Bible ("grab a copy of God's word", "turn to", "open your Bibles", "if you have your Bible", "let's read"): treat them as strong hints that the message starts there or just before. They are hints, not rules: not every pastor says one, and a book named inside an announcement is not the start. When the transcript opens with the message itself, choose sentence 0.

Answer with:
- startSentence: the id of the first sentence of the message. Choose the sentence that begins the handoff (for example "All right, grab a copy of God's word, turn to Micah."), not one in the middle of it.
- confidence: "high" when the handoff to the message is clear; "low" when it is not (no clear handoff, or several places could be it).
- reason: one plain sentence a pastor would read, under 25 words: what happens there.
- alternates: two or three other places a person might reasonably start instead (for example where the welcome starts, where an interview starts, where the announcements end), each with a label of 2 to 6 words. Not the same sentence as startSentence.`;

export function startPrompt(sentences: Sentence[]): string {
  const lines = sentences
    .map((s, i) => `[${i}] ${clock(s.startSeconds - sentences[0]!.startSeconds)} ${hasScriptureCue(s.text) ? "(scripture cue) " : ""}${s.text}`)
    .join("\n");
  return `<transcript>\n${lines}\n</transcript>\n\nWhich sentence does the message begin on?`;
}

export interface PickedStart {
  startSeconds: number;
  pick: StartPick;
  /** For the job step: where it starts and who chose it. */
  note: string;
}

/**
 * The start of the message, from a word-level transcript of the sermon as detected (`detected.startSeconds` is
 * where the audio passes put it, already on a sentence). Null when the transcript has no sentence in the window.
 */
export async function pickStart(
  words: TranscriptSegment[],
  detected: { startSeconds: number; endSeconds: number },
  model: AiModel | null,
  opts: { signal?: AbortSignal; onError?: (err: unknown) => void } = {},
): Promise<PickedStart | null> {
  const windowEnd = detected.startSeconds + Math.min(WINDOW_SECONDS, WINDOW_SHARE * (detected.endSeconds - detected.startSeconds));
  const sentences = sentencesFromWords(words).filter((s) => s.endSeconds > detected.startSeconds + 0.5 && s.startSeconds < windowEnd);
  if (sentences.length === 0) return null;
  // Sentence 0 opens where the audio passes put the start; the rest open on their own first word.
  const at = (i: number) => (i === 0 ? detected.startSeconds : sentenceStart(sentences, i));
  const choice = (i: number, label: string): StartChoice => ({ startSeconds: at(i), label, line: oneLine(sentences[i]!.text, 160) });
  const cues = sentences.flatMap((s, i) => (i > 0 && hasScriptureCue(s.text) ? [i] : []));

  let why: string;
  if (model) {
    try {
      const raw = await model.generate({ feature: "sermon_start", system: START_SYSTEM, prompt: startPrompt(sentences), schema: START_JSON_SCHEMA }, { signal: opts.signal });
      const answer = Answer.safeParse(raw);
      if (answer.success && sentences[answer.data.startSentence]) {
        const a = answer.data;
        // Not sure: the start stays where the speaking starts (cutting a preacher's opening is worse than keeping a
        // welcome), and the model's choice is the first other place offered.
        const start = a.confidence === "high" ? a.startSentence : 0;
        const others: StartChoice[] = [
          ...(start !== a.startSentence ? [choice(a.startSentence, "Message may begin")] : []),
          // The welcome next, so keeping everything after the worship is always one click away.
          ...(start > 0 ? [choice(0, "Where the speaking starts")] : []),
          ...a.alternates.filter((x) => sentences[x.sentence]).map((x) => choice(x.sentence, x.label)),
          ...cues.map((i) => choice(i, "Scripture reading")),
        ];
        const chosen = choice(start, start === 0 ? "Where the speaking starts" : "Message begins");
        return {
          startSeconds: chosen.startSeconds,
          pick: { confidence: a.confidence, by: "ai", reason: oneLine(a.reason, 300), chosen, alternates: distinct(chosen, others) },
          note: `Starts at ${clock(chosen.startSeconds)} on "${oneLine(chosen.line ?? "", 70)}" (${model.name}${a.confidence === "low" ? ", not sure" : ""})`,
        };
      }
      why = answer.success ? `it chose sentence ${answer.data.startSentence}, which does not exist` : "its answer did not match the schema";
      opts.onError?.(new Error(`start pick: ${why}`));
    } catch (err) {
      if (opts.signal?.aborted) throw err;
      opts.onError?.(err);
      why = failureReason(err);
    }
  } else why = "AI is off";

  const chosen = choice(0, "Where the speaking starts");
  return {
    startSeconds: chosen.startSeconds,
    pick: {
      confidence: "low",
      by: "rules",
      reason: "Studio couldn't tell where the message begins, so the edit starts where the speaking after the music starts.",
      chosen,
      alternates: distinct(chosen, [...cues.map((i) => choice(i, "Scripture reading")), ...afterLongestPauses(sentences).map((i) => choice(i, "After a pause"))]),
    },
    note: `Not sure where the message begins (${why}); check the start`,
  };
}

/** Up to `MAX_ALTERNATES` choices, in the order given, none within `SAME_CHOICE_SECONDS` of another or the chosen one. */
function distinct(chosen: StartChoice, others: StartChoice[]): StartChoice[] {
  const out: StartChoice[] = [];
  for (const c of others) {
    if ([chosen, ...out].some((o) => Math.abs(o.startSeconds - c.startSeconds) < SAME_CHOICE_SECONDS)) continue;
    out.push(c);
    if (out.length === MAX_ALTERNATES) break;
  }
  return out;
}

/** The sentences after the two longest gaps in speech: a handoff (applause, someone walking up) leaves one. */
function afterLongestPauses(sentences: Sentence[]): number[] {
  return sentences
    .map((s, i) => ({ i, gap: i > 0 ? s.startSeconds - sentences[i - 1]!.endSeconds : 0 }))
    .filter((x) => x.gap >= 2)
    .sort((a, b) => b.gap - a.gap)
    .slice(0, 2)
    .map((x) => x.i);
}

const clock = (s: number) => {
  const t = Math.max(0, Math.round(s));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const sec = String(t % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
};
