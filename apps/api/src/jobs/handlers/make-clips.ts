import { clips, type Db, type DbTx, sermons } from "@studio/db";
import { CLIP_RULES } from "@studio/shared";
import { and, eq } from "drizzle-orm";
import { captionLines } from "../../clips/captions.ts";
import { clipTitle, pickClips, type Word } from "../../clips/pick.ts";
import { extractAudioArgs, run } from "../../media/ffmpeg.ts";
import { sermonKey } from "../../media/storage.ts";
import { enqueueJob } from "../queue.ts";
import { NonRetryableError } from "../errors.ts";
import type { JobKindHandler } from "../types.ts";

export interface MakeClipsPayload {
  editRevision: number;
}

/** Where Make clips caches the word timings of one edit revision (the trim editor reads them too). */
export const wordsKey = (churchId: string, sermonId: string, revision: number) => sermonKey(churchId, sermonId, `work/words-r${revision}.json`);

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
 * Make clips (spec criterion 7): transcribe the edited sermon word by word, pick 3–5 moments of 30–60 s that
 * open on a strong line and end on a full sentence, save them with their captions and queue one render each.
 *
 * Safe to run twice: the transcript is cached per edit revision, and clip rows are inserted only if this
 * revision has none yet (in one transaction with their render jobs), so a retry never doubles the clips.
 */
export const makeClips: JobKindHandler = {
  async run(job, { db, storage, step, signal, transcriber: findTranscriber }) {
    const payload = job.payload as unknown as MakeClipsPayload;
    const [sermon] = await db.select().from(sermons).where(eq(sermons.id, job.sermonId));
    if (!sermon) throw new NonRetryableError(`sermon ${job.sermonId} not found`);
    if (sermon.editRevision !== payload.editRevision || !sermon.masterStorageKey || sermon.status !== "ready") {
      throw new NonRetryableError("The sermon was edited again after Make clips was clicked. Click Make clips again for the new edit.");
    }
    const key = (name: string) => sermonKey(sermon.churchId, sermon.id, name);

    await step("transcribe", "running");
    const cacheKey = wordsKey(sermon.churchId, sermon.id, payload.editRevision);
    let words: Word[];
    let transcriberName: string;
    if (await storage.exists(cacheKey)) {
      const cached = (await storage.file(cacheKey).json()) as { transcriber: string; words: Word[] };
      words = cached.words;
      transcriberName = cached.transcriber;
    } else {
      const transcriber = await findTranscriber();
      if (!transcriber) throw new NonRetryableError("No speech-to-text is set up on this computer, so clips can't have captions.");
      transcriberName = transcriber.name;
      await step("transcribe", "running", `Listening with ${transcriber.name}`);
      const wavKey = key(`work/master-r${payload.editRevision}-16k.wav`);
      await run("ffmpeg", extractAudioArgs(storage.pathFor(sermon.masterStorageKey), await storage.prepareWrite(wavKey)), { signal });
      const workDir = (await storage.prepareWrite(key("work/x"))).replace(/\/x$/, "");
      const duration = sermon.durationSeconds ?? 0;
      words = await transcriber.transcribe(storage.pathFor(wavKey), { startSeconds: 0, endSeconds: duration }, workDir, { granularity: "word", signal });
      await storage.write(cacheKey, JSON.stringify({ transcriber: transcriberName, words }));
      await storage.remove(wavKey);
    }
    await step("transcribe", "done", `${words.length} words (${transcriberName})`);

    await step("pick_moments", "running");
    // Only the sermon: not the opening or closing clip around it.
    const opening = sermon.editReport?.openingClipSeconds ?? 0;
    const closing = sermon.editReport?.closingClipSeconds ?? 0;
    const picked = pickClips(words, { withinStartSeconds: opening, withinEndSeconds: (sermon.durationSeconds ?? 0) - closing });
    if (picked.length === 0) {
      throw new NonRetryableError(`No ${CLIP_RULES.minSeconds}–${CLIP_RULES.maxSeconds} second stretch of speech that starts and ends on a full sentence was found.`);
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
              picked.map((c) => ({
                sermonId: sermon.id,
                title: clipTitle(c.openingLine),
                startSeconds: c.startSeconds,
                endSeconds: c.endSeconds,
                editRevision: payload.editRevision,
                score: c.score,
                reason: c.reasons.join(", ") || null,
                captions: captionLines(words, c.startSeconds, c.endSeconds),
              })),
            )
            .returning();
      for (const r of rows) if (r.status === "pending") await enqueueReel(tx, r);
      return rows;
    });
    const detail = `${made.length} clips, ${made.map((c) => `${Math.round(c.endSeconds - c.startSeconds)} s`).join(", ")}`;
    await step("pick_moments", "done", detail);
    return { clips: made.map((c) => ({ id: c.id, start: c.startSeconds, end: c.endSeconds, score: c.score, reason: c.reason })) };
  },
};
