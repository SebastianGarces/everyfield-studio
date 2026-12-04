import { z } from "zod";
import type { Sentence } from "../clips/pick.ts";
import { acceptCorrections, type Correction } from "./corrections.ts";
import { type AiModel, failureReason, jsonSchemaOf, oneLine } from "./model.ts";

/**
 * AI-written publishing copy: the YouTube title and description for the sermon, and a title and social caption
 * for each clip. The model writes the parts (summary, scripture cited, chapter starts as sentence ids, captions);
 * code checks them against the transcript and builds the description, adding the church name itself. Like the
 * clip judge: one retry with the exact problems, then null (the publish fields keep today's defaults).
 *
 * Copy is only a suggestion: it prefills fields the pastor edits, and nothing here publishes anything.
 */

export interface CopyClip {
  id: string;
  startSeconds: number;
  endSeconds: number;
  text: string;
}

export interface CopyRequest {
  sentences: Sentence[];
  sermon: { title: string; preacher: string | null; preachedOn: string | null; churchName: string };
  clips: CopyClip[];
  retry?: { previous: unknown; problems: string[] };
}

export const YOUTUBE_TITLE_MAX = 60;
/** YouTube shows chapters only when there are 3+, the first at 0:00, each at least 10 s long. */
const MIN_CHAPTERS = 3;
const MIN_CHAPTER_SECONDS = 10;

const CopyAnswer = z.strictObject({
  youtube: z.strictObject({
    title: z.string().min(1).max(200),
    summary: z.string().min(1).max(1200),
    scripture: z.array(z.string().min(1).max(60)).max(20),
    chapters: z.array(z.strictObject({ startSentence: z.number().int(), label: z.string().min(1).max(120) })).max(20),
  }),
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
export const COPY_JSON_SCHEMA = (() => {
  const schema = jsonSchemaOf(CopyAnswer) as { properties: { clips: { items: { required: string[] } } } };
  schema.properties.clips.items.required.push("corrections");
  return schema as unknown as Record<string, unknown>;
})();

export const COPY_SYSTEM = `You write publishing copy for a church sermon: the YouTube post for the full sermon video, and a post for each short vertical clip. You get the sermon transcript as numbered sentences ([id] start-end seconds, then the text; from speech-to-text, so ignore small slips), the sermon's details, and the clips.

YouTube:
- title: at most ${YOUTUBE_TITLE_MAX} characters. Plain and true to the message; no clickbait, no ALL CAPS, no emoji, no hashtags. The passage can be in it (e.g. "Who Is Like the Lord? | Micah 1").
- summary: 2 to 3 sentences on what the sermon teaches, written for someone deciding whether to watch.
- scripture: every Bible reference the sermon cites, written like "Micah 6:8" or "Micah 1:1-7", in the order first cited. Only references actually said in the transcript.
- chapters: ${MIN_CHAPTERS} to 8 chapters marking where the sermon moves to a new section. Each is the id of the sentence where it starts and a short label (2-6 words). The first chapter starts at sentence 0. Chapters are at least a minute apart.

Each clip (by its id):
- title: 3-8 words, true to what is said, no emoji, no hashtags.
- caption: 1-2 sentences for Instagram/TikTok/Shorts that invite people in; may quote a line from the clip. No hashtags in the caption.
- hashtags: 3 to 5 relevant hashtags (e.g. "#faith", "#Micah"), no spaces.
- corrections: each clip's text is burned into the video as captions exactly as written, so read it word by word for speech-to-text mistakes: a word that does not fit its sentence because it was misheard as a different word that sounds the same or nearly so (e.g. {"heard": "prey", "meant": "pray"} in "let's prey together", or "their" written for "there"). Use the sermon to decide what was said. One word for one word, "heard" spelled as in the clip. Never reword, rephrase, fix grammar, or change a name or word you are not sure of. An empty list when there is nothing to fix.

Write warmly and plainly, like the church's own media team. Never invent things the sermon does not say.`;

export function copyPrompt(req: CopyRequest): string {
  const lines = req.sentences.map((s, id) => `[${id}] ${s.startSeconds.toFixed(1)}-${s.endSeconds.toFixed(1)} ${s.text}`).join("\n");
  const { title, preacher, preachedOn, churchName } = req.sermon;
  const clips = req.clips.map((c) => `<clip id="${c.id}" seconds="${Math.round(c.endSeconds - c.startSeconds)}">\n${c.text}\n</clip>`).join("\n");
  let prompt = `<sermon church="${churchName}" title="${title}"${preacher ? ` preacher="${preacher}"` : ""}${preachedOn ? ` date="${preachedOn}"` : ""} />\n\n<transcript>\n${lines}\n</transcript>\n\n<clips>\n${clips}\n</clips>`;
  if (req.retry) {
    prompt += `\n\nYour previous answer was:\n${JSON.stringify(req.retry.previous)}\n\nIt had these problems:\n${req.retry.problems.map((p) => `- ${p}`).join("\n")}\n\nAnswer again with every problem fixed.`;
  }
  return prompt;
}

export interface PublishingCopy {
  youtube: { title: string; description: string; scripture: string[]; chapters: { seconds: number; label: string }[] };
  /** By clip id: a title, a ready-to-paste social caption with hashtags, and accepted caption corrections. */
  clips: Map<string, { title: string; socialCaption: string; corrections: Correction[] }>;
  /** Corrections the rules refused (for the log; they never cause a retry). */
  refusedCorrections: string[];
}

/** Checks an answer against the transcript; returns the copy, or the problems phrased for the retry. */
export function validateCopy(raw: unknown, req: CopyRequest): { copy: PublishingCopy | null; problems: string[] } {
  const parsed = CopyAnswer.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { copy: null, problems: [`The answer did not match the JSON schema (${issue?.path.join(".") || "root"}: ${issue?.message}).`] };
  }
  const { youtube, clips } = parsed.data;
  const problems: string[] = [];

  const title = oneLine(youtube.title, 200).replace(/^["'“”]+|["'“”]+$/g, "");
  if (title.length > YOUTUBE_TITLE_MAX) problems.push(`The YouTube title is ${title.length} characters; it must be at most ${YOUTUBE_TITLE_MAX}.`);
  const letters = title.replace(/[^A-Za-z]/g, "");
  if (/#|!!|\?\?|you won'?t believe|shocking/i.test(title) || (letters.length > 8 && letters.replace(/[^A-Z]/g, "").length / letters.length > 0.6)) {
    problems.push("The YouTube title reads as clickbait (hashtags, ALL CAPS, !! or hype words); make it plain.");
  }

  const summary = oneLine(youtube.summary, 1200);
  const sentenceCount = summary.split(/(?<=[.!?])\s+(?=[A-Z"“])/).filter((s) => s.trim()).length;
  if (sentenceCount < 2 || sentenceCount > 3) problems.push(`The summary has ${sentenceCount} sentences; write 2 to 3.`);

  // A reference counts only when its book is said in the sermon: the model must not invent passages.
  const spoken = req.sentences.map((s) => s.text).join(" ").toLowerCase();
  const scripture = [...new Set(youtube.scripture.map((r) => oneLine(r, 60)))];
  for (const ref of scripture) {
    const book = ref.replace(/\s*\d+([:.]\d+)?([-–]\d+([:.]\d+)?)?\s*$/, "").trim();
    if (!/^([1-3]\s?)?[A-Z][A-Za-z]+( [A-Za-z]+)*\s+\d+/.test(ref)) problems.push(`"${ref}" is not a Bible reference like "Micah 6:8".`);
    else if (!spoken.includes(book.replace(/^[1-3]\s?/, "").toLowerCase())) problems.push(`"${ref}": the sermon never mentions ${book}; list only references it cites.`);
  }

  const chapters: { seconds: number; label: string }[] = [];
  const sorted = [...youtube.chapters].sort((a, b) => a.startSentence - b.startSentence);
  for (const [i, ch] of sorted.entries()) {
    const s = req.sentences[ch.startSentence];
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

  const byId = new Map<string, { title: string; socialCaption: string; corrections: Correction[] }>();
  const refusedCorrections: string[] = [];
  const want = new Set(req.clips.map((c) => c.id));
  for (const c of clips) {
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

  if (problems.length) return { copy: null, problems };
  return { copy: { youtube: { title, description: describe(summary, scripture, chapters, req.sermon), scripture, chapters }, clips: byId, refusedCorrections }, problems };
}

/** The YouTube description: summary, scripture, chapters, then who preached it where. */
export function describe(summary: string, scripture: string[], chapters: { seconds: number; label: string }[], sermon: CopyRequest["sermon"]): string {
  const parts = [summary];
  if (scripture.length) parts.push(`Scripture: ${scripture.join(", ")}`);
  if (chapters.length) parts.push(`Chapters\n${chapters.map((c) => `${timestamp(c.seconds)} ${c.label}`).join("\n")}`);
  parts.push([sermon.preacher, sermon.churchName, sermon.preachedOn].filter(Boolean).join(" · "));
  // YouTube rejects < and > in a description.
  return parts.join("\n\n").replace(/[<>]/g, "");
}

export interface CopyResult {
  copy: PublishingCopy | null;
  /** For the job step: "written by Claude haiku (local CLI)" or "AI copy unavailable (…), so the usual titles stay". */
  note: string;
  attempts: number;
  problems: string[][];
}

/** Ask for copy; check it; on problems ask once more with them listed; otherwise give up (null copy). */
export async function writeCopy(req: CopyRequest, model: AiModel, opts: { signal?: AbortSignal; onError?: (err: unknown) => void } = {}): Promise<CopyResult> {
  const problems: string[][] = [];
  let previous: unknown = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    let raw: unknown;
    const ask = attempt === 1 ? req : { ...req, retry: { previous, problems: problems.at(-1)! } };
    try {
      raw = await model.generate({ feature: "publishing_copy", system: COPY_SYSTEM, prompt: copyPrompt(ask), schema: COPY_JSON_SCHEMA }, { signal: opts.signal });
    } catch (err) {
      opts.signal?.throwIfAborted();
      opts.onError?.(err);
      return { copy: null, note: `AI copy unavailable (${failureReason(err)}), so the usual titles stay`, attempts: attempt, problems };
    }
    const checked = validateCopy(raw, req);
    if (checked.copy) return { copy: checked.copy, note: `written by AI, ${model.name}${attempt > 1 ? " on its second try" : ""}`, attempts: attempt, problems };
    problems.push(checked.problems);
    previous = raw;
  }
  return { copy: null, note: `AI copy unavailable (${oneLine(problems.at(-1)![0]!, 120)}), so the usual titles stay`, attempts: 2, problems };
}

const timestamp = (s: number) => {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(Math.floor(s % 60)).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
};
