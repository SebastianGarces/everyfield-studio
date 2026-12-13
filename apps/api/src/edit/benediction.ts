import type { Closing } from "@studio/shared";
import { z } from "zod";
import { type AiModel, failureReason, jsonSchemaOf, oneLine } from "../ai/model.ts";
import { type Sentence, sentencesFromWords, sentenceStart } from "./boundaries.ts";
import type { TranscriptSegment } from "./transcriber.ts";

/**
 * The benediction closes the edit. After the sermon a service often goes on with communion, a song or a response,
 * and then the pastor sends the room out with a blessing ("Now may the God of peace…"). Ending the edit on the
 * sermon's last words cut that blessing off and made the end abrupt (seen on a real communion Sunday). So the edit
 * keeps the benediction as its last segment and leaves out everything between the sermon's end and it.
 *
 * A language model reads the transcript after the sermon as numbered sentences and names the benediction's first
 * and last sentence, or none. Code checks the answer, and backs it with a rule for when there is no answer: a
 * sentence with a blessing formula ("the Lord bless you and keep you", "now may the God of peace") marks a
 * benediction when there is no model or the model fails. A model that read the words and saw none is trusted. With
 * neither, the edit ends where it always did.
 */

/** How much of the service after the sermon is read for a benediction. Communion and a song fit in this. */
export const AFTER_SERMON_SECONDS = 25 * 60;
/** A benediction is a short blessing: an answer longer than this is not one. */
const MAX_BENEDICTION_SECONDS = 180;
/** A benediction that starts this close after the sermon's end is part of its last words: the sermon end moves to it. */
const JOIN_SECONDS = 3;
/** The rule's benediction runs on through sentences that follow within this, up to its "amen". */
const RULE_FOLLOW_SECONDS = 2;

/**
 * Blessing formulas a pastor uses to send the room out. Specific on purpose: "peace", "bless" or "grace" alone occur
 * in any service, so only the formula itself counts.
 */
const BLESSING_FORMULAS = [
  String.raw`(the )?lord bless you and keep you`,
  String.raw`make his face (to )?shine (up)?on you`,
  String.raw`lift up his countenance`,
  String.raw`(now )?may the god of (peace|hope|all grace)`,
  String.raw`now (unto|to) him who is able`,
  String.raw`(the )?grace of (our|the) lord jesus( christ)? be with you`,
  String.raw`go (out )?in (the )?peace of`,
];
const BLESSING = new RegExp(`\\b(${BLESSING_FORMULAS.join("|")})\\b`, "i");
/** The word that introduces a benediction ("Your benediction today comes from Hebrews 13"). On its own it is no blessing. */
const INTRO = /\bbenediction\b/i;
const plain = (sentence: string) => sentence.replace(/[’‘]/g, "'");

/** True when a transcript sentence holds a blessing formula. */
export const hasBlessing = (sentence: string) => BLESSING.test(plain(sentence));
/** True when a sentence is a blessing or names the benediction: marked for the model as a hint. */
export const hasBenedictionCue = (sentence: string) => hasBlessing(sentence) || INTRO.test(plain(sentence));

const Answer = z.strictObject({
  found: z.boolean(),
  firstSentence: z.number().int().nullable(),
  lastSentence: z.number().int().nullable(),
  reason: z.string().min(1).max(300),
});
export const BENEDICTION_JSON_SCHEMA = jsonSchemaOf(Answer);

/**
 * The rule, as the model reads it. The edit always closes on the benediction when the service has one: this prompt
 * is the only place the model is told so, and `findBenediction` holds it to that.
 */
export const BENEDICTION_SYSTEM = `You find the benediction that closes a church service, so the edited sermon video can always end on it. You get the transcript from where the sermon ends to the end of the recording, as numbered sentences: [id] minutes:seconds after the sermon's end, then the text. It comes from speech-to-text, so ignore small slips. Sentences marked "(blessing cue)" contain a blessing formula: strong hints, not rules.

Rule: the edit always ends with the benediction. The sermon is kept, everything between the sermon's end and the benediction (communion, the Lord's Supper, songs, a response time, an offering, announcements) is removed, and the benediction is the final part of the edit. If the service has no benediction, say so: the edit then ends where the sermon ends.

The benediction is the pastor's closing blessing that sends the room out, usually near the very end: for example "The Lord bless you and keep you…", "Now may the God of peace…", "Now to him who is able…", "The grace of the Lord Jesus Christ be with you", often introduced by a line such as "Your benediction today comes from Hebrews 13". It is not a prayer inside communion, not the sermon's own closing prayer, not a song lyric, and not a sign-off like "have a great week".

Answer with:
- found: true when there is a benediction, false when there is none.
- firstSentence: the id of its first sentence, including a line that introduces it ("Receive this benediction", "Your benediction comes from…"). Null when found is false.
- lastSentence: the id of its last sentence, usually the one ending "amen". End on the blessing itself: not on announcements, an invitation to talk or "have a great week" after it. Null when found is false.
- reason: one plain sentence a pastor would read, under 25 words: where the benediction is, or why there is none.`;

export function benedictionPrompt(sentences: Sentence[], sermonEndSeconds: number): string {
  const lines = sentences
    .map((s, i) => `[${i}] ${clock(s.startSeconds - sermonEndSeconds)} ${hasBenedictionCue(s.text) ? "(blessing cue) " : ""}${s.text}`)
    .join("\n");
  return `<transcript>\n${lines}\n</transcript>\n\nWhere is the benediction that should close the edit?`;
}

export interface FoundBenediction {
  closing: Closing | null;
  /** For the job step: where the benediction is and who found it, or why the edit ends on the sermon. */
  note: string;
}

/**
 * The benediction after the sermon, from a word-level transcript of the service after `sermon.endSeconds`. Only
 * sentences that start after the sermon's end are read: a blessing before it is inside the sermon and already kept.
 */
export async function findBenediction(
  words: TranscriptSegment[],
  sermon: { startSeconds: number; endSeconds: number },
  model: AiModel | null,
  opts: { signal?: AbortSignal; onError?: (err: unknown) => void } = {},
): Promise<FoundBenediction> {
  const all = sentencesFromWords(words);
  const from = all.findIndex((s) => s.startSeconds >= sermon.endSeconds - 0.5);
  const sentences = from < 0 ? [] : all.slice(from);
  if (sentences.length === 0) return { closing: null, note: "Nothing is said after the sermon, so it ends on the sermon" };
  const span = (first: number, last: number, by: Closing["by"]): Closing => {
    const a = sentences[first]!;
    const b = sentences[last]!;
    const next = sentences[last + 1];
    // The same lead-in and tail the sermon's own ends get (`snapToSentences`): never inside the next sentence.
    const startSeconds = from + first > 0 ? sentenceStart(all, from + first) : Math.max(0, a.startSeconds - 0.3);
    const endSeconds = round(Math.min(b.endSeconds + 0.5, next ? next.startSeconds - 0.1 : Infinity));
    return { startSeconds, endSeconds, line: oneLine(sentences.slice(first, last + 1).map((s) => s.text).join(" "), 200), by };
  };
  const usable = (first: number, last: number) =>
    first >= 0 && last >= first && last < sentences.length && sentences[last]!.endSeconds - sentences[first]!.startSeconds <= MAX_BENEDICTION_SECONDS;

  const ruled = byRule(sentences);
  let why: string;
  if (model) {
    try {
      const raw = await model.generate(
        { feature: "benediction", system: BENEDICTION_SYSTEM, prompt: benedictionPrompt(sentences, sermon.endSeconds), schema: BENEDICTION_JSON_SCHEMA },
        { signal: opts.signal },
      );
      const answer = Answer.safeParse(raw);
      if (answer.success && answer.data.found && usable(answer.data.firstSentence ?? -1, answer.data.lastSentence ?? -1)) {
        const closing = span(answer.data.firstSentence!, answer.data.lastSentence!, "ai");
        return { closing, note: `Ends on the benediction at ${clock(closing.startSeconds)} ("${oneLine(closing.line, 60)}", ${model.name})` };
      }
      // The model read the words and saw none: trust it. A sung "The Lord bless you and keep you" or a blessing during
      // communion has the formula without being the benediction, and only the model can tell.
      if (answer.success && !answer.data.found) return { closing: null, note: `No benediction after the sermon (${model.name}), so it ends on the sermon` };
      why = answer.success ? "its answer named sentences that are not a benediction" : "its answer did not match the schema";
      opts.onError?.(new Error(`benediction: ${why}`));
    } catch (err) {
      if (opts.signal?.aborted) throw err;
      opts.onError?.(err);
      why = failureReason(err);
    }
  } else why = "AI is off";

  if (!ruled) return { closing: null, note: `No benediction found after the sermon (${why}), so it ends on the sermon` };
  const closing = span(ruled.first, ruled.last, "rules");
  return { closing, note: `Ends on the benediction at ${clock(closing.startSeconds)} ("${oneLine(closing.line, 60)}"; found by its blessing cue, ${why})` };
}

/**
 * The rule, used only when no model answered: the last sentence with a blessing formula, back through the blessing
 * sentences and the line that names the benediction just before it, and on through the sentences that follow without
 * a pause up to its "amen". The word "benediction" alone ("next week's benediction") is never one.
 */
function byRule(sentences: Sentence[]): { first: number; last: number } | null {
  const cue = sentences.findLastIndex((s) => hasBlessing(s.text));
  if (cue < 0) return null;
  let first = cue;
  while (first > 0 && hasBenedictionCue(sentences[first - 1]!.text) && sentences[first]!.startSeconds - sentences[first - 1]!.endSeconds <= RULE_FOLLOW_SECONDS) first--;
  let last = cue;
  const amen = (s: Sentence) => /\bamen[.!]?\s*$/i.test(s.text);
  while (
    !amen(sentences[last]!) &&
    sentences[last + 1] &&
    sentences[last + 1]!.startSeconds - sentences[last]!.endSeconds <= RULE_FOLLOW_SECONDS &&
    sentences[last + 1]!.endSeconds - sentences[first]!.startSeconds <= MAX_BENEDICTION_SECONDS &&
    // Runs on only into the blessing's own close: a sign-off ("have a great week") is not part of it.
    /\b(amen|forever|glory|peace|grace|keep you|with you( all)?)\b/i.test(sentences[last + 1]!.text)
  )
    last++;
  return { first, last };
}

/**
 * Where the edit ends, given where the sermon ends and the benediction found after it. The closing is appended as
 * its own segment only when there is something to remove between them:
 *
 * - none found, or it ends before the sermon does (the sermon already holds it): the sermon end stands, no closing.
 * - it overlaps the sermon's end or starts within `JOIN_SECONDS` of it (the sermon's last words): the sermon end
 *   moves to the benediction's end, one segment, no second cut.
 * - otherwise: the sermon end stands and the benediction is kept after the gap.
 */
export function settleClosing(sermon: { startSeconds: number; endSeconds: number }, closing: Closing | null): { endSeconds: number; closing: Closing | null } {
  if (!closing || closing.endSeconds <= sermon.endSeconds + 0.05 || closing.startSeconds < sermon.startSeconds) return { endSeconds: sermon.endSeconds, closing: null };
  if (closing.startSeconds <= sermon.endSeconds + JOIN_SECONDS) return { endSeconds: closing.endSeconds, closing: null };
  return { endSeconds: sermon.endSeconds, closing };
}

const round = (n: number) => Math.round(n * 1000) / 1000;
const clock = (s: number) => {
  const t = Math.max(0, Math.round(s));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const sec = String(t % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
};
