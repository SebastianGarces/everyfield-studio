import { churches, type Db, type DbTx, sermons } from "@studio/db";
import { and, eq } from "drizzle-orm";
import { writeYouTubeCopy } from "../../ai/copy.ts";
import { dbUsageSink, metered } from "../../ai/metered.ts";
import { toSentences, usableWords } from "../../clips/pick.ts";
import { pendingSteps } from "../steps.ts";
import { enqueueJob, enqueueOrRetry } from "../queue.ts";
import { NonRetryableError } from "../errors.ts";
import type { JobKindHandler } from "../types.ts";
import { clipWords, wordsKey } from "./make-clips.ts";

export interface YouTubeCopyPayload {
  editRevision: number;
}

export const youtubeCopyJobKey = (sermonId: string, revision: number) => `youtube_copy:${sermonId}:r${revision}`;

const input = (sermonId: string, editRevision: number) => ({
  sermonId,
  kind: "youtube_copy" as const,
  idempotencyKey: youtubeCopyJobKey(sermonId, editRevision),
  payload: { editRevision } satisfies YouTubeCopyPayload,
  maxAttempts: 2,
  steps: pendingSteps("youtube_copy"),
});

/** Queue the YouTube copy for one edit revision. The auto-edit commit calls it; the same revision twice is one job. */
export const enqueueYouTubeCopy = (db: Db | DbTx, sermonId: string, editRevision: number) => enqueueJob(db, input(sermonId, editRevision));

/** The publish page's Write with AI click: queue it, or run a failed one again. */
export const requestYouTubeCopy = (db: Db | DbTx, sermonId: string, editRevision: number) => enqueueOrRetry(db, input(sermonId, editRevision));

/**
 * The suggested YouTube title and description for one edit revision: transcribe the edit (cached per revision,
 * shared with Make clips), have AI write the copy, and save it as `youtubeSuggestion`, which only prefills the
 * publish form. Nothing is published and the pastor's own text is never touched.
 *
 * Runs after every edit, so the description is ready before anyone opens the publish page and does not depend on
 * Make clips. With AI off or no speech-to-text it does nothing (the form keeps the sermon's details). When the
 * AI answers badly twice the job fails, so the page offers Try again. Safe to run twice: a revision that already
 * has a suggestion is skipped, and the save only lands while the sermon is still at that revision.
 */
export const youtubeCopy: JobKindHandler = {
  async run(job, { db, storage, step, signal, log, transcriber: findTranscriber, ai: findBackend }) {
    const { editRevision } = job.payload as unknown as YouTubeCopyPayload;
    const [sermon] = await db.select().from(sermons).where(eq(sermons.id, job.sermonId));
    if (!sermon) throw new NonRetryableError(`sermon ${job.sermonId} not found`);
    const skipAll = async (why: string) => {
      await step("transcribe", "skipped", why);
      await step("write_copy", "skipped", why);
      return { skipped: why };
    };
    if (sermon.editRevision !== editRevision || sermon.status !== "ready" || !sermon.masterStorageKey) return skipAll("The sermon was edited again");
    if (sermon.youtubeSuggestion?.editRevision === editRevision) return skipAll("Already written for this edit");

    const backend = await findBackend();
    if (!backend) return skipAll("AI is off (STUDIO_AI=off, or the Claude CLI is not installed)");
    const cached = await storage.exists(wordsKey(sermon.churchId, sermon.id, editRevision));
    if (!cached && !(await findTranscriber())) return skipAll("No speech-to-text is set up on this computer");

    await step("transcribe", "running");
    const { words, transcriber } = await clipWords(storage, sermon, editRevision, {
      findTranscriber,
      signal,
      onListen: (name) => step("transcribe", "running", `Listening with ${name}`),
    });
    await step("transcribe", "done", `${words.length} words (${transcriber})`);

    const model = metered(backend, dbUsageSink(db), { sermonId: sermon.id });
    await step("write_copy", "running", `Writing with ${model.name}`);
    const [church] = await db.select({ name: churches.name }).from(churches).where(eq(churches.id, sermon.churchId));
    const result = await writeYouTubeCopy(
      {
        sentences: toSentences(usableWords(words)),
        sermon: { title: sermon.title, preacher: sermon.preacher, preachedOn: sermon.preachedOn, churchName: church?.name ?? "" },
      },
      model,
      { signal, onError: (err) => log("AI YouTube copy failed", { error: err instanceof Error ? err.message : String(err) }) },
    );
    if (result.problems.length) log("AI YouTube copy answers had problems", { problems: result.problems });
    if (!result.copy) throw new NonRetryableError(`${result.note.charAt(0).toUpperCase()}${result.note.slice(1)}. The description keeps the sermon's details.`);

    const { title, description } = result.copy;
    const saved = await db
      .update(sermons)
      .set({ youtubeSuggestion: { editRevision, title, description, by: model.name } })
      .where(and(eq(sermons.id, sermon.id), eq(sermons.editRevision, editRevision)))
      .returning({ id: sermons.id });
    await step("write_copy", "done", saved.length ? `Written by AI, ${model.name}${result.attempts > 1 ? " on its second try" : ""}` : "The sermon was edited again; not saved");
    return { title, attempts: result.attempts, saved: saved.length > 0 };
  },
};
