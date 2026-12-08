import { churches, clips, type Db, type DbTx, sermons } from "@studio/db";
import { CLIP_RULES, formatClipLength } from "@studio/shared";
import { and, eq } from "drizzle-orm";
import { captionLines } from "../../clips/captions.ts";
import { applyCorrections, type Correction } from "../../ai/corrections.ts";
import { type ClipCopy, type CopyResult, writeClipCopy } from "../../ai/copy.ts";
import { dbUsageSink, metered } from "../../ai/metered.ts";
import { chooseClips, clipJudge } from "../../clips/judge.ts";
import { toSentences, usableWords, type Word } from "../../clips/pick.ts";
import { extractAudioArgs, run } from "../../media/ffmpeg.ts";
import { type MediaStorage, sermonKey } from "../../media/storage.ts";
import { alignWordsToAudio, WORD_ALIGNMENT } from "../../clips/align.ts";
import { retimeClips } from "../../clips/retime.ts";
import { readWavLevels } from "../../edit/analysis.ts";
import type { TranscriberSource } from "../../edit/transcriber.ts";
import { enqueueJob } from "../queue.ts";
import { NonRetryableError } from "../errors.ts";
import type { JobKindHandler } from "../types.ts";

export interface MakeClipsPayload {
  editRevision: number;
}

/** Where Make clips caches the word timings of one edit revision (the trim editor reads them too). */
export const wordsKey = (churchId: string, sermonId: string, revision: number) => sermonKey(churchId, sermonId, `work/words-r${revision}.json`);

interface CachedWords {
  transcriber: string;
  words: Word[];
  /** `WORD_ALIGNMENT` once the boundaries sit on the audio's pauses; absent in caches from before. */
  alignment?: string;
}

/**
 * The word timings of one edit revision, cached: transcribed once (whisper.cpp, word by word), then each word
 * boundary moved onto the pause the audio shows there (`alignWordsToAudio`), so clip padding has real gaps to
 * use. A cache from before the alignment is aligned once and rewritten; the words themselves don't change.
 */
export async function clipWords(
  storage: MediaStorage,
  sermon: { id: string; churchId: string; masterStorageKey: string | null; durationSeconds: number | null },
  revision: number,
  opts: { findTranscriber?: TranscriberSource; signal?: AbortSignal; onListen?: (name: string) => Promise<unknown> | void; dryRun?: boolean } = {},
): Promise<{ words: Word[]; transcriber: string }> {
  const cacheKey = wordsKey(sermon.churchId, sermon.id, revision);
  const cached = (await storage.exists(cacheKey)) ? ((await storage.file(cacheKey).json()) as CachedWords) : null;
  if (cached?.alignment === WORD_ALIGNMENT) return cached;
  if (!sermon.masterStorageKey) throw new NonRetryableError("The sermon has no edited master yet.");
  const wavKey = sermonKey(sermon.churchId, sermon.id, `work/master-r${revision}-16k.wav`);
  await run("ffmpeg", extractAudioArgs(storage.pathFor(sermon.masterStorageKey), await storage.prepareWrite(wavKey)), { signal: opts.signal });
  try {
    let transcriber = cached?.transcriber;
    let words = cached?.words;
    if (!words) {
      const found = opts.findTranscriber ? await opts.findTranscriber() : null;
      if (!found) throw new NonRetryableError("No speech-to-text is set up on this computer, so clips can't have captions.");
      transcriber = found.name;
      await opts.onListen?.(found.name);
      const workDir = (await storage.prepareWrite(sermonKey(sermon.churchId, sermon.id, "work/x"))).replace(/\/x$/, "");
      words = await found.transcribe(storage.pathFor(wavKey), { startSeconds: 0, endSeconds: sermon.durationSeconds ?? 0 }, workDir, { granularity: "word", signal: opts.signal });
    }
    const levels = await readWavLevels(storage.pathFor(wavKey));
    const aligned: CachedWords = { transcriber: transcriber!, words: alignWordsToAudio(words, levels.db), alignment: WORD_ALIGNMENT };
    if (!opts.dryRun) await storage.write(cacheKey, JSON.stringify(aligned));
    return { words: aligned.words, transcriber: aligned.transcriber };
  } finally {
    await storage.remove(wavKey);
  }
}

/**
 * Apply each clip's accepted caption corrections to the words inside it and, when any word changed, rewrite the
 * cached words, so captions now and after a Trim read the corrected word. Each changed word keeps whisper's
 * original in `heard`.
 */
export async function correctWords(
  storage: MediaStorage,
  sermon: { id: string; churchId: string },
  revision: number,
  cached: { words: Word[]; transcriber: string },
  clipFixes: { startSeconds: number; endSeconds: number; corrections: Correction[] }[],
  opts: { dryRun?: boolean } = {},
): Promise<{ words: Word[]; changed: { heard: string; meant: string; seconds: number }[] }> {
  let words = cached.words;
  for (const c of clipFixes) words = applyCorrections(words, c, c.corrections).words;
  const changed = words.flatMap((w, i) => (w !== cached.words[i] ? [{ heard: cached.words[i]!.text, meant: w.text, seconds: w.startSeconds }] : []));
  if (changed.length && !opts.dryRun) {
    const next: CachedWords = { transcriber: cached.transcriber, words, alignment: WORD_ALIGNMENT };
    await storage.write(wordsKey(sermon.churchId, sermon.id, revision), JSON.stringify(next));
  }
  return { words, changed };
}

export const reelJobKey = (clipId: string, captionRevision: number) => `reel_render:${clipId}:c${captionRevision}`;

/** Queue the render of one clip at its current caption revision. Same revision twice → same job. */
export function enqueueReel(db: Db | DbTx, clip: { id: string; sermonId: string; captionRevision: number }) {
  return enqueueJob(db, {
    sermonId: clip.sermonId,
    clipId: clip.id,
    kind: "reel_render",
    idempotencyKey: reelJobKey(clip.id, clip.captionRevision),
    payload: { captionRevision: clip.captionRevision },
    maxAttempts: 2,
  });
}

/**
 * Make clips (spec criterion 7): transcribe the edited sermon word by word, pick 3–5 moments of 30 s to 3:00 on
 * sentence edges, save them with their captions and queue one render each. The AI judge (when on) chooses the
 * moments and writes each one's title and reason; when it is off or fails, the rule-based picker does. Then AI
 * writes each clip's title and social caption, which only prefill fields the pastor edits; when it fails, the
 * usual titles stay. (The YouTube title and description come from the youtube_copy job, run after every edit.)
 * Nothing is published here.
 *
 * Safe to run twice: the transcript is cached per edit revision, and clip rows are inserted only if this
 * revision has none yet (in one transaction with their render jobs), so a retry never doubles the clips. A retry
 * after the clips were saved does not ask the judge again.
 */
export const makeClips: JobKindHandler = {
  async run(job, { db, storage, step, signal, log, transcriber: findTranscriber, aligner: findAligner, ai: findBackend }) {
    const payload = job.payload as unknown as MakeClipsPayload;
    const [sermon] = await db.select().from(sermons).where(eq(sermons.id, job.sermonId));
    if (!sermon) throw new NonRetryableError(`sermon ${job.sermonId} not found`);
    if (sermon.editRevision !== payload.editRevision || !sermon.masterStorageKey || sermon.status !== "ready") {
      throw new NonRetryableError("The sermon was edited again after Make clips was clicked. Click Make clips again for the new edit.");
    }
    const key = (name: string) => sermonKey(sermon.churchId, sermon.id, name);

    await step("transcribe", "running");
    const { words, transcriber: transcriberName } = await clipWords(storage, sermon, payload.editRevision, {
      findTranscriber,
      signal,
      onListen: (name) => step("transcribe", "running", `Listening with ${name}`),
    });
    await step("transcribe", "done", `${words.length} words (${transcriberName})`);

    await step("pick_moments", "running");
    // Only the sermon: not the opening or closing clip around it.
    const opening = sermon.editReport?.openingClipSeconds ?? 0;
    const closing = sermon.editReport?.closingClipSeconds ?? 0;
    const range = { withinStartSeconds: opening, withinEndSeconds: (sermon.durationSeconds ?? 0) - closing };
    const saved = await db
      .select({ id: clips.id })
      .from(clips)
      .where(and(eq(clips.sermonId, sermon.id), eq(clips.editRevision, payload.editRevision)))
      .limit(1);
    const backend = saved.length ? null : await findBackend();
    const model = backend ? metered(backend, dbUsageSink(db), { sermonId: sermon.id }) : null;
    const judge = model ? clipJudge(model) : null;
    if (judge) await step("pick_moments", "running", `Reading the transcript with the AI judge (${judge.name})`);
    const chosen = await chooseClips(words, judge, {
      ...range,
      signal,
      onError: (err) => log("clip judge failed; using rule picks", { error: err instanceof Error ? err.message : String(err) }),
    });
    if (chosen.problems.length) log("clip judge answers had problems", { problems: chosen.problems, by: chosen.by });
    let picked = chosen.picks;
    if (picked.length === 0 && !saved.length) {
      throw new NonRetryableError(`No stretch of ${formatClipLength(CLIP_RULES.minSeconds)} to ${formatClipLength(CLIP_RULES.maxSeconds)} of speech that starts and ends on a full sentence was found.`);
    }

    // Each new clip's words re-timed from its own audio: the sermon-long transcript's word times drift (see retime.ts).
    let timedWords = words;
    if (picked.length && !saved.length && sermon.masterStorageKey) {
      const aligner = await findAligner().catch(() => null);
      const listener = aligner ? await findTranscriber().catch(() => null) : await findTranscriber();
      if (aligner || listener) {
        await step("pick_moments", "running", `Timing the captions to each clip with ${aligner?.name ?? listener!.name}`);
        const workDir = (await storage.prepareWrite(key("work/x"))).replace(/\/x$/, "");
        const retimed = await retimeClips(words, picked, {
          master: storage.pathFor(sermon.masterStorageKey),
          masterSeconds: sermon.durationSeconds ?? Infinity,
          aligner,
          transcriber: listener,
          workDir,
          bounds: { lo: range.withinStartSeconds, hi: range.withinEndSeconds },
          signal,
          onError: (err, method) =>
            log(method === "aligner" ? "aligning a clip's words failed; using whisper's times for it" : "re-hearing a clip failed; it keeps the sermon-long word times", {
              error: err instanceof Error ? err.message : String(err),
            }),
        });
        log("clip word timing", { methods: retimed.methods });
        timedWords = retimed.words;
        // Cut points padded around the re-timed first and last word, so no clip loses either.
        picked = picked.map((p, i) => ({ ...p, ...retimed.windows[i]! }));
        const cache: CachedWords = { transcriber: transcriberName, words: timedWords, alignment: WORD_ALIGNMENT };
        await storage.write(wordsKey(sermon.churchId, sermon.id, payload.editRevision), JSON.stringify(cache));
      }
    }
    // Clip copy, before saving, so each clip row is written once with its final title and caption.
    let copy: CopyResult<ClipCopy> | null = null;
    if (model && picked.length) {
      await step("pick_moments", "done", pickDetail(picked.map((p) => p.endSeconds - p.startSeconds), chosen.note));
      await step("write_copy", "running", `Writing with ${model.name}`);
      const [church] = await db.select({ name: churches.name }).from(churches).where(eq(churches.id, sermon.churchId));
      copy = await writeClipCopy(
        {
          sentences: toSentences(usableWords(words)),
          sermon: { title: sermon.title, preacher: sermon.preacher, preachedOn: sermon.preachedOn, churchName: church?.name ?? "" },
          clips: picked.map((c, i) => ({ id: `clip${i + 1}`, startSeconds: c.startSeconds, endSeconds: c.endSeconds, text: c.words.map((w) => w.text).join(" ") })),
        },
        model,
        { signal, onError: (err) => log("AI copy failed; keeping the usual titles", { error: err instanceof Error ? err.message : String(err) }) },
      );
      if (copy.problems.length) log("AI copy answers had problems", { problems: copy.problems });
    }
    const clipCopy = (i: number) => copy?.copy?.clips.get(`clip${i + 1}`);
    // Misheard words the copy call named (and the rules accepted) are fixed before captions are built.
    let captionWords = timedWords;
    let corrected: { heard: string; meant: string }[] = [];
    if (copy?.copy) {
      if (copy.copy.refusedCorrections.length) log("caption corrections refused", { refused: copy.copy.refusedCorrections });
      const fixes = picked.map((c, i) => ({ startSeconds: c.startSeconds, endSeconds: c.endSeconds, corrections: clipCopy(i)?.corrections ?? [] }));
      const out = await correctWords(storage, sermon, payload.editRevision, { words: timedWords, transcriber: transcriberName }, fixes);
      captionWords = out.words;
      corrected = out.changed;
      if (corrected.length) log("caption words corrected", { corrected });
    }

    const made = await db.transaction(async (tx) => {
      await tx.select({ id: sermons.id }).from(sermons).where(eq(sermons.id, sermon.id)).for("update");
      const existing = await tx
        .select()
        .from(clips)
        .where(and(eq(clips.sermonId, sermon.id), eq(clips.editRevision, payload.editRevision)));
      const rows = existing.length
        ? existing
        : await tx
            .insert(clips)
            .values(
              picked.map((c, i) => ({
                sermonId: sermon.id,
                title: clipCopy(i)?.title ?? c.title,
                startSeconds: c.startSeconds,
                endSeconds: c.endSeconds,
                editRevision: payload.editRevision,
                score: c.score,
                reason: c.why,
                socialCaption: clipCopy(i)?.socialCaption ?? null,
                captions: captionLines(captionWords, c.startSeconds, c.endSeconds),
              })),
            )
            .returning();
      for (const r of rows) if (r.status === "pending") await enqueueReel(tx, r);
      return rows;
    });
    await step("pick_moments", "done", pickDetail(made.map((c) => c.endSeconds - c.startSeconds), saved.length ? null : chosen.note));
    if (copy) await step("write_copy", "done", capitalize(copy.note) + (copy.copy ? "" : ", so the usual titles stay") + correctedNote(corrected));
    else await step("write_copy", "skipped", saved.length ? null : "AI is off (STUDIO_AI=off, or the Claude CLI is not installed)");
    return {
      pickedBy: saved.length ? "earlier run" : chosen.by,
      judgeNote: chosen.note,
      judgeAttempts: chosen.attempts,
      copyNote: copy?.note ?? null,
      clips: made.map((c) => ({ id: c.id, start: c.startSeconds, end: c.endSeconds, score: c.score, title: c.title, reason: c.reason })),
    };
  },
};

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const pickDetail = (lengths: number[], note: string | null) => {
  const base = `${lengths.length} clips, ${lengths.map(formatClipLength).join(", ")}`;
  return note ? `${base}. ${capitalize(note)}` : base;
};

/** "; caption fixed: naval → navel" for the job step, or nothing. */
function correctedNote(corrected: { heard: string; meant: string }[]): string {
  if (!corrected.length) return "";
  const pairs = [...new Set(corrected.map((c) => `${c.heard.replace(/[^A-Za-z']/g, "")} → ${c.meant.replace(/[^A-Za-z']/g, "")}`))];
  return `; caption ${pairs.length === 1 ? "fix" : "fixes"}: ${pairs.join(", ")}`;
}
