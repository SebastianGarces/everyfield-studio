import { z } from "zod";
import type { AiFeature } from "@studio/shared";
import type { Sentence } from "../clips/pick.ts";
import { acceptCorrections, type Correction } from "./corrections.ts";
import { type AiModel, failureReason, jsonSchemaOf, oneLine } from "./model.ts";

/**
 * AI-written publishing copy, in two independent calls:
 *
 * - YouTube copy (`writeYouTubeCopy`, run by the youtube_copy job after every edit): the title and the parts of
 *   the description (summary paragraphs, a takeaway, scripture cited, chapter starts as sentence ids). Code checks
 *   them against the transcript and builds the description, adding the sermon's title, preacher, church and date.
 * - Clip copy (`writeClipCopy`, run by Make clips): a title, social caption, hashtags and caption corrections per
 *   clip.
 *
 * Each is checked on its own, so a bad clip answer never costs the sermon its description, and the description
 * never waits for clips. Like the clip judge: one retry with the exact problems, then null (the fields keep their
 * defaults). Copy is only a suggestion: it prefills fields the pastor edits, and nothing here publishes anything.
 */

export interface CopyClip {
  id: string;
  startSeconds: number;
  endSeconds: number;
  text: string;
}

export interface CopySermon {
  title: string;
  preacher: string | null;
  preachedOn: string | null;
  churchName: string;
}

export interface YouTubeCopyRequest {
  sentences: Sentence[];
  sermon: CopySermon;
}

export interface ClipCopyRequest {
  sentences: Sentence[];
  sermon: CopySermon;
  clips: CopyClip[];
}

export const YOUTUBE_TITLE_MAX = 60;
/** YouTube counts the description limit in bytes. */
const YOUTUBE_DESCRIPTION_MAX_BYTES = 5000;
/** YouTube shows chapters only when there are 3+, the first at 0:00, each at least 10 s long. */
const MIN_CHAPTERS = 3;
const MIN_CHAPTER_SECONDS = 10;
/** The summary has to say what the message is about: a line that repeats the title is refused. */
const SUMMARY = { minParagraphs: 2, maxParagraphs: 3, maxSentencesEach: 4, minWords: 70 } as const;

// ── YouTube ─────────────────────────────────────────────────────────────────────────────────────────────────

const YouTubeAnswer = z.strictObject({
  title: z.string().min(1).max(200),
  summary: z.array(z.string().min(1).max(1200)).min(1).max(6),
  takeaway: z.string().min(1).max(400),
  scripture: z.array(z.string().min(1).max(60)).max(20),
  chapters: z.array(z.strictObject({ startSentence: z.number().int(), label: z.string().min(1).max(120) })).max(20),
});
export const YOUTUBE_COPY_JSON_SCHEMA = jsonSchemaOf(YouTubeAnswer);

export const YOUTUBE_COPY_SYSTEM = `You write the YouTube post for a church's sermon video: its title and the parts of its description. You get the sermon's details and its transcript as numbered sentences ([id] start-end seconds, then the text; from speech-to-text, so ignore small slips and misheard words). The video may open and close with a short church bumper; ignore those.

- title: at most ${YOUTUBE_TITLE_MAX} characters. Plain and true to the message; no clickbait, no ALL CAPS, no emoji, no hashtags. The main passage can be in it (e.g. "Who Is Like the Lord? | Micah 1").
- summary: ${SUMMARY.minParagraphs} or ${SUMMARY.maxParagraphs} short paragraphs, each 2 to ${SUMMARY.maxSentencesEach} sentences, for someone deciding whether to watch. Say what the message is about: the passage or question it starts from, the main points in the order the preacher makes them, and the stories or illustrations that carry them. Write in the church's own voice, warm and plain ("This week we…", "Pastor Ana walks us through…"); speak to the viewer as "you" where it fits. Don't open with the sermon's title, date or church name (they are added below the description), and don't write "In this sermon".
- takeaway: one sentence the viewer can carry into their week, drawn from the sermon's own application or call to respond.
- scripture: every Bible reference the sermon cites, written like "Micah 6:8" or "Micah 1:1-7", in the order first cited. Only references actually said in the transcript.
- chapters: ${MIN_CHAPTERS} to 8 chapters marking where the sermon moves to a new section. Each is the id of the sentence where it starts and a short label (2-6 words). The first chapter starts at sentence 0. Chapters are at least a minute apart.

Never invent anything the transcript does not say: no names, numbers, stories, quotes or passages that are not in it. When a part is unclear, say less rather than guess.

Names: this is public. Name the preacher only as the sermon details give it (preacher="…"); without it, say "our pastor" or "Pastor" without a name, since speech-to-text misspells names. Never name anyone else from the service (people in the announcements, families, children, people prayed for), in the summary or in a chapter label; Bible figures and well-known authors quoted are fine.`;

export function youtubeCopyPrompt(req: YouTubeCopyRequest, retry?: Retry): string {
  return withRetry(`${sermonTag(req.sermon)}\n\n${transcript(req.sentences)}`, retry);
}

export interface YouTubeCopy {
  title: string;
  description: string;
  scripture: string[];
  chapters: { seconds: number; label: string }[];
}

/** Checks a YouTube answer against the transcript; returns the copy, or the problems phrased for the retry. */
export function validateYouTubeCopy(raw: unknown, req: YouTubeCopyRequest): Checked<YouTubeCopy> {
  const parsed = YouTubeAnswer.safeParse(raw);
  if (!parsed.success) return schemaProblem(parsed.error);
  const answer = parsed.data;
  const problems: string[] = [];

  const title = oneLine(answer.title, 200).replace(/^["'“”]+|["'“”]+$/g, "");
  if (title.length > YOUTUBE_TITLE_MAX) problems.push(`The YouTube title is ${title.length} characters; it must be at most ${YOUTUBE_TITLE_MAX}.`);
  const letters = title.replace(/[^A-Za-z]/g, "");
  if (/#|!!|\?\?|you won'?t believe|shocking/i.test(title) || (letters.length > 8 && letters.replace(/[^A-Z]/g, "").length / letters.length > 0.6)) {
    problems.push("The YouTube title reads as clickbait (hashtags, ALL CAPS, !! or hype words); make it plain.");
  }

  const paragraphs = answer.summary.map((p) => oneLine(p, 1200)).filter(Boolean);
  if (paragraphs.length < SUMMARY.minParagraphs || paragraphs.length > SUMMARY.maxParagraphs) {
    problems.push(`The summary has ${paragraphs.length} paragraphs; write ${SUMMARY.minParagraphs} or ${SUMMARY.maxParagraphs}.`);
  }
  for (const [i, p] of paragraphs.entries()) {
    const n = sentenceCount(p);
    if (n > SUMMARY.maxSentencesEach) problems.push(`Summary paragraph ${i + 1} has ${n} sentences; keep each to ${SUMMARY.maxSentencesEach} or fewer.`);
  }
  const words = paragraphs.join(" ").split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
  if (words < SUMMARY.minWords) problems.push(`The summary is ${words} words; write at least ${SUMMARY.minWords} on what the message teaches.`);
  const takeaway = oneLine(answer.takeaway, 400);
  if (sentenceCount(takeaway) !== 1) problems.push("The takeaway must be one sentence.");

  const scripture = checkScripture(answer.scripture, req.sentences, problems);
  const chapters = checkChapters(answer.chapters, req.sentences, problems);

  if (problems.length) return { value: null, problems };
  const description = describe({ summary: paragraphs, takeaway, scripture, chapters }, req.sermon);
  const bytes = new TextEncoder().encode(description).length;
  if (bytes > YOUTUBE_DESCRIPTION_MAX_BYTES) return { value: null, problems: [`The description is ${bytes} bytes; YouTube allows ${YOUTUBE_DESCRIPTION_MAX_BYTES}. Write it shorter.`] };
  return { value: { title, description, scripture, chapters }, problems };
}

/**
 * The YouTube description: the summary paragraphs and takeaway, the scripture cited, the chapters, then the
 * sermon's title, preacher, church and date.
 */
export function describe(
  parts: { summary: string[]; takeaway: string; scripture: string[]; chapters: { seconds: number; label: string }[] },
  sermon: CopySermon,
): string {
  const out = [...parts.summary, parts.takeaway];
  if (parts.scripture.length) out.push(`Scripture: ${parts.scripture.join(", ")}`);
  if (parts.chapters.length) out.push(`Chapters\n${parts.chapters.map((c) => `${timestamp(c.seconds)} ${c.label}`).join("\n")}`);
  out.push([sermon.title, sermon.preacher, sermon.churchName, sermon.preachedOn ? longDate(sermon.preachedOn) : null].filter(Boolean).join(" · "));
  // YouTube rejects < and > in a description.
  return out.join("\n\n").replace(/[<>]/g, "");
}

// ── Clips ───────────────────────────────────────────────────────────────────────────────────────────────────

const ClipAnswer = z.strictObject({
  clips: z.array(
    z.strictObject({
      id: z.string(),
      title: z.string().min(1).max(200),
      caption: z.string().min(1).max(1000),
      hashtags: z.array(z.string().min(1).max(60)).max(10),
      corrections: z.array(z.strictObject({ heard: z.string().max(60), meant: z.string().max(60) })).max(20).optional(),
    }),
  ),
});
/**
 * What the model is given: every clip must answer `corrections` (an empty list is fine), so it looks at each
 * clip's words. Parsing stays lenient: an answer without the list is not worth a retry.
 */
export const CLIP_COPY_JSON_SCHEMA = (() => {
  const schema = jsonSchemaOf(ClipAnswer) as { properties: { clips: { items: { required: string[] } } } };
  schema.properties.clips.items.required.push("corrections");
  return schema as unknown as Record<string, unknown>;
})();

export const CLIP_COPY_SYSTEM = `You write the social post for each short vertical clip cut from a church sermon. You get the sermon transcript as numbered sentences ([id] start-end seconds, then the text; from speech-to-text, so ignore small slips), the sermon's details, and the clips.

Each clip (by its id):
- title: 3-8 words, true to what is said, no emoji, no hashtags.
- caption: 1-2 sentences for Instagram/TikTok/Shorts that invite people in; may quote a line from the clip. No hashtags in the caption.
- hashtags: 3 to 5 relevant hashtags (e.g. "#faith", "#Micah"), no spaces.
- corrections: each clip's text is burned into the video as captions exactly as written, so read it word by word for speech-to-text mistakes: a word that does not fit its sentence because it was misheard as a different word that sounds the same or nearly so (e.g. {"heard": "prey", "meant": "pray"} in "let's prey together", or "their" written for "there"). Use the sermon to decide what was said. One word for one word, "heard" spelled as in the clip. Never reword, rephrase, fix grammar, or change a name or word you are not sure of. An empty list when there is nothing to fix.

Write warmly and plainly, like the church's own media team. Never invent things the sermon does not say.`;

export function clipCopyPrompt(req: ClipCopyRequest, retry?: Retry): string {
  const clips = req.clips.map((c) => `<clip id="${c.id}" seconds="${Math.round(c.endSeconds - c.startSeconds)}">\n${c.text}\n</clip>`).join("\n");
  return withRetry(`${sermonTag(req.sermon)}\n\n${transcript(req.sentences)}\n\n<clips>\n${clips}\n</clips>`, retry);
}

export interface ClipCopy {
  /** By clip id: a title, a ready-to-paste social caption with hashtags, and accepted caption corrections. */
  clips: Map<string, { title: string; socialCaption: string; corrections: Correction[] }>;
  /** Corrections the rules refused (for the log; they never cause a retry). */
  refusedCorrections: string[];
}

export function validateClipCopy(raw: unknown, req: ClipCopyRequest): Checked<ClipCopy> {
  const parsed = ClipAnswer.safeParse(raw);
  if (!parsed.success) return schemaProblem(parsed.error);
  const problems: string[] = [];
  const byId: ClipCopy["clips"] = new Map();
  const refusedCorrections: string[] = [];
  const want = new Set(req.clips.map((c) => c.id));
  for (const c of parsed.data.clips) {
    if (!want.has(c.id)) {
      problems.push(`There is no clip "${c.id}".`);
      continue;
    }
    if (byId.has(c.id)) problems.push(`Clip "${c.id}" has copy twice.`);
    const tags = [...new Set(c.hashtags.map((h) => `#${h.replace(/^#+/, "").replace(/\s+/g, "")}`))].filter((h) => /^#[\p{L}][\p{L}\p{N}_]*$/u.test(h));
    if (tags.length < 3 || tags.length > 5) problems.push(`Clip "${c.id}" has ${tags.length} usable hashtags; give 3 to 5 like "#faith".`);
    const clipTitle = oneLine(c.title.replace(/#\w+/g, ""), 120).replace(/^["'“”]+|["'“”]+$/g, "");
    if (clipTitle.length > 80) problems.push(`Clip "${c.id}"'s title is too long (${clipTitle.length} characters).`);
    const caption = c.caption.replace(/(^|\s)#[\p{L}\p{N}_]+/gu, "").trim();
    const fixes = acceptCorrections(c.corrections ?? [], req.clips.find((x) => x.id === c.id)!.text);
    refusedCorrections.push(...fixes.refused.map((r) => `${c.id}: ${r}`));
    byId.set(c.id, { title: clipTitle, socialCaption: `${caption}\n\n${tags.join(" ")}`, corrections: fixes.accepted });
  }
  const missing = [...want].filter((id) => !byId.has(id));
  if (missing.length) problems.push(`Write copy for every clip; missing: ${missing.join(", ")}.`);
  if (problems.length) return { value: null, problems };
  return { value: { clips: byId, refusedCorrections }, problems };
}

// ── Asking ──────────────────────────────────────────────────────────────────────────────────────────────────

export interface CopyResult<T> {
  copy: T | null;
  /** For the job step: "written by AI, Claude haiku (local CLI)" or "AI copy unavailable (…)". */
  note: string;
  attempts: number;
  problems: string[][];
}

type AskOpts = { signal?: AbortSignal; onError?: (err: unknown) => void };

/** Ask for the YouTube title and description; check them; on problems ask once more with them listed. */
export function writeYouTubeCopy(req: YouTubeCopyRequest, model: AiModel, opts: AskOpts = {}): Promise<CopyResult<YouTubeCopy>> {
  return ask(model, "youtube_copy", YOUTUBE_COPY_SYSTEM, YOUTUBE_COPY_JSON_SCHEMA, (retry) => youtubeCopyPrompt(req, retry), (raw) => validateYouTubeCopy(raw, req), opts);
}

/** Ask for each clip's title, caption and corrections; check them; on problems ask once more with them listed. */
export function writeClipCopy(req: ClipCopyRequest, model: AiModel, opts: AskOpts = {}): Promise<CopyResult<ClipCopy>> {
  return ask(model, "publishing_copy", CLIP_COPY_SYSTEM, CLIP_COPY_JSON_SCHEMA, (retry) => clipCopyPrompt(req, retry), (raw) => validateClipCopy(raw, req), opts);
}

interface Retry {
  previous: unknown;
  problems: string[];
}
type Checked<T> = { value: T | null; problems: string[] };

async function ask<T>(
  model: AiModel,
  feature: AiFeature,
  system: string,
  schema: Record<string, unknown>,
  prompt: (retry?: Retry) => string,
  validate: (raw: unknown) => Checked<T>,
  opts: AskOpts,
): Promise<CopyResult<T>> {
  const problems: string[][] = [];
  let previous: unknown = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    let raw: unknown;
    try {
      raw = await model.generate({ feature, system, prompt: prompt(attempt === 1 ? undefined : { previous, problems: problems.at(-1)! }), schema }, { signal: opts.signal });
    } catch (err) {
      opts.signal?.throwIfAborted();
      opts.onError?.(err);
      return { copy: null, note: `AI copy unavailable (${failureReason(err)})`, attempts: attempt, problems };
    }
    const checked = validate(raw);
    if (checked.value) return { copy: checked.value, note: `written by AI, ${model.name}${attempt > 1 ? " on its second try" : ""}`, attempts: attempt, problems };
    problems.push(checked.problems);
    previous = raw;
  }
  return { copy: null, note: `AI copy unavailable (${oneLine(problems.at(-1)![0]!, 120).replace(/\.$/, "")})`, attempts: 2, problems };
}

// ── Shared checks and formatting ────────────────────────────────────────────────────────────────────────────

function sermonTag({ title, preacher, preachedOn, churchName }: CopySermon): string {
  const attr = (v: string) => v.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  return `<sermon church="${attr(churchName)}" title="${attr(title)}"${preacher ? ` preacher="${attr(preacher)}"` : ""}${preachedOn ? ` date="${preachedOn}"` : ""} />`;
}

function transcript(sentences: Sentence[]): string {
  return `<transcript>\n${sentences.map((s, id) => `[${id}] ${s.startSeconds.toFixed(1)}-${s.endSeconds.toFixed(1)} ${s.text}`).join("\n")}\n</transcript>`;
}

function withRetry(prompt: string, retry?: Retry): string {
  if (!retry) return prompt;
  return `${prompt}\n\nYour previous answer was:\n${JSON.stringify(retry.previous)}\n\nIt had these problems:\n${retry.problems.map((p) => `- ${p}`).join("\n")}\n\nAnswer again with every problem fixed.`;
}

function schemaProblem(error: z.ZodError): Checked<never> {
  const issue = error.issues[0];
  return { value: null, problems: [`The answer did not match the JSON schema (${issue?.path.join(".") || "root"}: ${issue?.message}).`] };
}

const sentenceCount = (text: string) => text.split(/(?<=[.!?])\s+(?=[A-Z"“])/).filter((s) => s.trim()).length;

/** A reference counts only when its book is said in the sermon: the model must not invent passages. */
function checkScripture(refs: string[], sentences: Sentence[], problems: string[]): string[] {
  const spoken = sentences.map((s) => s.text).join(" ").toLowerCase();
  const scripture = [...new Set(refs.map((r) => oneLine(r, 60)))];
  for (const ref of scripture) {
    const book = ref.replace(/\s*\d+([:.]\d+)?([-–]\d+([:.]\d+)?)?\s*$/, "").trim();
    if (!/^([1-3]\s?)?[A-Z][A-Za-z]+( [A-Za-z]+)*\s+\d+/.test(ref)) problems.push(`"${ref}" is not a Bible reference like "Micah 6:8".`);
    else if (!spoken.includes(book.replace(/^[1-3]\s?/, "").toLowerCase())) problems.push(`"${ref}": the sermon never mentions ${book}; list only references it cites.`);
  }
  return scripture;
}

function checkChapters(raw: { startSentence: number; label: string }[], sentences: Sentence[], problems: string[]) {
  const chapters: { seconds: number; label: string }[] = [];
  const sorted = [...raw].sort((a, b) => a.startSentence - b.startSentence);
  for (const [i, ch] of sorted.entries()) {
    const s = sentences[ch.startSentence];
    if (!s) {
      problems.push(`Chapter "${ch.label}" starts at sentence ${ch.startSentence}, which does not exist.`);
      continue;
    }
    // YouTube needs the first chapter at 0:00, whatever is said in the first second.
    const seconds = i === 0 ? 0 : Math.floor(s.startSeconds);
    const prev = chapters.at(-1);
    if (prev && seconds - prev.seconds < MIN_CHAPTER_SECONDS) {
      problems.push(`Chapter "${ch.label}" starts ${seconds - prev.seconds} s after "${prev.label}"; chapters must be at least 10 s apart (aim for a minute or more).`);
      continue;
    }
    chapters.push({ seconds, label: oneLine(ch.label, 60) });
  }
  if (sorted.length && sorted[0]!.startSentence !== 0) problems.push("The first chapter must start at sentence 0.");
  if (chapters.length < MIN_CHAPTERS) problems.push(`Write at least ${MIN_CHAPTERS} chapters (there are ${chapters.length} usable).`);
  return chapters;
}

const timestamp = (s: number) => {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(Math.floor(s % 60)).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
};

/** "2026-12-06" → "December 6, 2026" (the day it was preached; no time zone shift). */
const longDate = (date: string) => {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!)).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
};
