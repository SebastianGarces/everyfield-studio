import { EDIT_RULES } from "@studio/shared";
import { z } from "zod";
import { type AiModel, failureReason, jsonSchemaOf, oneLine } from "../ai/model.ts";
import type { AudioAnalysis } from "./analysis.ts";
import { sentencesFromWords } from "./boundaries.ts";
import type { Pause, PauseDecision } from "./plan.ts";
import type { TranscriptSegment } from "./transcriber.ts";

/**
 * Which pauses to keep, shorten or cut, read by a language model. The rules find every pause and where its cut
 * would go, but they only know that a pause is silent: the old rules cut the silence a pastor left for the room to
 * pray, and kept a sip of water as a jump cut. Here the model reads each pause with the words either side of it, its
 * length and what the audio heard inside it, and answers keep, shorten (to N seconds) or cut, with a short reason.
 *
 * The model only chooses among the pauses the rules found and how much of each to leave: `planEdit` still places
 * every cut inside the silence, so nothing lands mid-word, and still never leaves a piece under 2 s. Without a model,
 * or when it fails, times out or answers for a pause that does not exist, the rules decide that pause.
 */

/** Words of context either side of a pause: a sentence or so. */
const CONTEXT_WORDS = 30;
/** Pauses per call: one call for a usual sermon. */
const BATCH = 80;
/** The whole review, all batches: past this the rules decide, so a slow model never holds up the edit for long. */
export const PAUSE_REVIEW_TIMEOUT_MS = 240_000;
/** A decision from an earlier edit is reused for a pause whose ends moved less than this (a nudge re-measures them). */
const SAME_PAUSE_SECONDS = 0.3;

const Answer = z.strictObject({
  decisions: z.array(
    z.strictObject({
      id: z.number().int(),
      action: z.enum(["keep", "shorten", "cut"]),
      keepSeconds: z.number().nullable(),
      reason: z.string().min(1).max(200),
    }),
  ),
});
export const PAUSE_JSON_SCHEMA = jsonSchemaOf(Answer);

export const PAUSE_SYSTEM = `You edit the pauses out of a church sermon for its video and podcast. You get every pause of ${EDIT_RULES.minPauseSeconds} s or more: its id, where it is, how long it is, the words before and after it (from speech-to-text, so ignore small slips), what the audio heard inside it, and what the plain rules would do with it.

For each pause choose:
- "cut": dead air. Losing his place, drinking water, turning a page, waiting on a slide, a false start. Cut down to a short natural beat (${(2 * EDIT_RULES.pausePaddingSeconds).toFixed(1)} s). Most pauses are this.
- "keep": the pause belongs to the service. The room was invited to pray, reflect, confess, respond or read along, and the silence is them doing it; or the room is laughing or applauding; or a deliberate silence after a weighty line the preacher wants to land. Keep it whole.
- "shorten": a beat worth keeping but longer than a viewer will sit through. Give keepSeconds, the seconds to leave (between 1 and the pause's length).

Sounds with no words inside a pause (a sip of water, a cough, a page) are not speech: a pause that has them is usually a "cut". A prayer invitation keeps the silence for the prayer itself, not every pause near it. Inside a prayer he is praying aloud, a pause is part of its cadence: shorten it to about 1 s rather than cut it. Each reason is one plain sentence under 15 words a pastor would read, for example "He invites the room to pray; the silence is the prayer." Answer for every id.`;

/** One pause as the model reads it. Times are seconds of the raw recording. */
export interface PauseCandidate {
  id: number;
  pause: Pause;
  before: string;
  after: string;
  heard: string[];
}

/** The pauses the model is asked about: inside [start, end], not touching either end (those are trimmed by the rules). */
export function pauseCandidates(
  pauses: Pause[],
  words: TranscriptSegment[],
  range: { startSeconds: number; endSeconds: number },
  timeline: AudioAnalysis["timeline"] = [],
): PauseCandidate[] {
  const spoken = sentencesFromWords(words).flatMap((s) => s.wordTimes);
  const said = (ws: { text: string }[]) => oneLine(ws.map((w) => w.text).join(" "), 400);
  // whisper writes what it hears that is not speech in brackets or parentheses: [MUSIC], (laughs), (audience applauds).
  const sounds = words.filter((w) => /^[[(*♪]/.test(w.text.trim()));
  return pauses
    .filter((p) => p.endSeconds - p.startSeconds >= EDIT_RULES.minPauseSeconds && p.startSeconds > range.startSeconds && p.endSeconds < range.endSeconds)
    .map((pause, id) => {
      const heard: string[] = [];
      for (const n of pause.noises ?? []) heard.push(`a short sound with no words (${(n.endSeconds - n.startSeconds).toFixed(1)} s, ${(n.startSeconds - pause.startSeconds).toFixed(1)} s in)`);
      const music = timeline
        .filter((r) => r.kind === "music")
        .reduce((n, r) => n + Math.max(0, Math.min(r.endSeconds, pause.endSeconds) - Math.max(r.startSeconds, pause.startSeconds)), 0);
      if (music >= 0.5) heard.push(`music (${music.toFixed(1)} s)`);
      for (const w of sounds) if (w.startSeconds < pause.endSeconds + 0.5 && w.endSeconds > pause.startSeconds - 0.5) heard.push(`speech-to-text heard ${w.text.trim()}`);
      return {
        id,
        pause,
        before: said(spoken.filter((w) => w.startSeconds < pause.startSeconds).slice(-CONTEXT_WORDS)),
        after: said(spoken.filter((w) => w.startSeconds >= pause.endSeconds - 0.1).slice(0, CONTEXT_WORDS)),
        heard,
      };
    });
}

export function pausePrompt(candidates: PauseCandidate[], range: { startSeconds: number }): string {
  const lines = candidates.map((c) => {
    const len = c.pause.endSeconds - c.pause.startSeconds;
    const rules = c.pause.heldFor ? "keep (an invitation to pray or reflect is just before it)" : "cut";
    return [
      `<pause id="${c.id}" at="${clock(c.pause.startSeconds - range.startSeconds)}" seconds="${len.toFixed(1)}">`,
      `before: …${c.before}`,
      `after: ${c.after}…`,
      `heard: ${c.heard.length ? c.heard.join("; ") : "silence"}`,
      `rules: ${rules}`,
      `</pause>`,
    ].join("\n");
  });
  return `${lines.join("\n")}\n\nDecide every pause.`;
}

export interface PauseReview {
  /** The pauses with their decisions set; a pause the model did not decide keeps the rules'. */
  pauses: Pause[];
  by: "ai" | "rules";
  /** For the job step: who decided and, when the model failed, why. */
  note: string;
}

/** A decision cached from an earlier edit of the same sermon. */
export interface CachedDecision extends PauseDecision {
  startSeconds: number;
  endSeconds: number;
  model: string;
}

/**
 * The pauses with the model's decisions. `cached` holds decisions from an earlier edit of this sermon (a re-render
 * after a nudge asks only about pauses it has not seen). Never throws for a model failure: the rules decide instead.
 */
export async function reviewPauses(
  pauses: Pause[],
  words: TranscriptSegment[] | null,
  range: { startSeconds: number; endSeconds: number },
  model: AiModel | null,
  opts: { timeline?: AudioAnalysis["timeline"]; cached?: CachedDecision[]; signal?: AbortSignal; timeoutMs?: number; onError?: (err: unknown) => void } = {},
): Promise<PauseReview & { decided: CachedDecision[] }> {
  if (!words) return { pauses, by: "rules", note: "no transcript, so the rules decided the pauses", decided: [] };
  if (!model) return { pauses, by: "rules", note: "AI is off, so the rules decided the pauses", decided: [] };
  const candidates = pauseCandidates(pauses, words, range, opts.timeline);
  if (candidates.length === 0) return { pauses, by: "rules", note: "no pauses to decide", decided: [] };

  const decisions = new Map<number, PauseDecision>();
  const decided: CachedDecision[] = [];
  const remember = (c: PauseCandidate, d: PauseDecision) => {
    decisions.set(c.id, d);
    decided.push({ ...d, startSeconds: c.pause.startSeconds, endSeconds: c.pause.endSeconds, model: model.name });
  };
  for (const c of candidates) {
    const hit = opts.cached?.find(
      (d) => d.model === model.name && Math.abs(d.startSeconds - c.pause.startSeconds) < SAME_PAUSE_SECONDS && Math.abs(d.endSeconds - c.pause.endSeconds) < SAME_PAUSE_SECONDS,
    );
    if (hit) remember(c, { action: hit.action, keepSeconds: hit.keepSeconds, reason: hit.reason, by: "ai" });
  }

  const ask = candidates.filter((c) => !decisions.has(c.id));
  const timeoutMs = opts.timeoutMs ?? PAUSE_REVIEW_TIMEOUT_MS;
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
  let failed: string | null = null;
  for (let i = 0; i < ask.length && !failed; i += BATCH) {
    const batch = ask.slice(i, i + BATCH);
    try {
      const raw = await model.generate({ feature: "pause_review", system: PAUSE_SYSTEM, prompt: pausePrompt(batch, range), schema: PAUSE_JSON_SCHEMA }, { signal });
      const answer = Answer.safeParse(raw);
      if (!answer.success) {
        failed = "its answer did not match the schema";
        opts.onError?.(new Error(`pause review: ${failed}`));
        break;
      }
      for (const d of answer.data.decisions) {
        const c = batch.find((x) => x.id === d.id);
        if (!c || decisions.has(c.id)) continue; // an id it was not asked about, or a second answer for one
        remember(c, toDecision(d, c.pause.endSeconds - c.pause.startSeconds));
      }
    } catch (err) {
      if (opts.signal?.aborted) throw err;
      opts.onError?.(err);
      failed = timeout.aborted ? `timed out after ${Math.round(timeoutMs / 1000)} s` : failureReason(err);
    }
  }

  const missing = candidates.length - decisions.size;
  const out = pauses.map((p) => {
    const c = candidates.find((x) => x.pause === p);
    const d = c && decisions.get(c.id);
    return d ? { ...p, decision: d } : p;
  });
  const by = decisions.size > 0 ? "ai" : "rules";
  const note =
    by === "rules"
      ? `the rules decided the pauses (${failed ?? "no usable answer"})`
      : `${model.name} decided ${decisions.size} of ${candidates.length} pauses${missing ? `; the rules decided the rest${failed ? ` (${failed})` : ""}` : ""}`;
  return { pauses: out, by, note, decided };
}

/** The model's answer for one pause, checked: a shorten that leaves the whole pause is a keep, one that leaves less than the beat a cut. */
function toDecision(d: z.infer<typeof Answer>["decisions"][number], length: number): PauseDecision {
  const reason = oneLine(d.reason, 200);
  if (d.action !== "shorten") return { action: d.action, reason, by: "ai" };
  const keep = d.keepSeconds ?? 0;
  if (keep >= length - 0.2) return { action: "keep", reason, by: "ai" };
  if (keep <= 2 * EDIT_RULES.pausePaddingSeconds) return { action: "cut", reason, by: "ai" };
  return { action: "shorten", keepSeconds: keep, reason, by: "ai" };
}

const clock = (s: number) => {
  const t = Math.max(0, Math.round(s));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
};
