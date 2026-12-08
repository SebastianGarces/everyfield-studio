import { type Db, processingJobs, sermons } from "@studio/db";
import { and, eq } from "drizzle-orm";
import { type MediaStorage, sermonDir } from "../media/storage.ts";
import { type AiBackendSource, localAiBackend } from "../ai/model.ts";
import { type AlignerSource, localAligner } from "../clips/aligner.ts";
import { localTranscriber, type TranscriberSource } from "../edit/transcriber.ts";
import { reapOrphans } from "../media/children.ts";
import type { YouTubeApi } from "../youtube/google.ts";
import { claimNextJob, completeJob, failJob, releaseJobs } from "./queue.ts";
import { stepTracker } from "./steps.ts";
import type { JobContext, JobHandlers } from "./types.ts";

/** How often a running job refreshes its claim, and when a silent claim counts as abandoned. */
export const HEARTBEAT_MS = 20_000;
export const STALE_AFTER_SECONDS = 120;

export interface RunOnceOptions {
  /** Aborted when the worker shuts down; handlers pass it to every child process. */
  signal?: AbortSignal;
  youtube?: YouTubeApi | null;
  /** Speech-to-text for clips; the local whisper.cpp unless a test supplies one. */
  transcriber?: TranscriberSource;
  /** Forced aligner for caption timing; the local install unless a test supplies one (or `async () => null`). */
  aligner?: AlignerSource;
  /** The language-model backend for AI features; `STUDIO_AI` and the installed CLI decide unless a test supplies one. */
  ai?: AiBackendSource;
}

/** Claim and run one job. Returns false when the queue is empty. */
export async function runOnce(
  db: Db,
  storage: MediaStorage,
  handlers: JobHandlers,
  workerId: string,
  opts: RunOnceOptions = {},
): Promise<boolean> {
  const job = await claimNextJob(db, workerId, STALE_AFTER_SECONDS);
  if (!job) return false;
  const log: JobContext["log"] = (message, fields) =>
    console.log(JSON.stringify({ at: new Date().toISOString(), worker: workerId, job: job.id, kind: job.kind, message, ...fields }));
  const step = stepTracker(db, job, workerId);
  const ctx: JobContext = {
    db,
    storage,
    log,
    step,
    signal: opts.signal ?? new AbortController().signal,
    youtube: opts.youtube ?? null,
    transcriber: opts.transcriber ?? (() => localTranscriber()),
    aligner: opts.aligner ?? (() => localAligner()),
    ai: opts.ai ?? (() => localAiBackend()),
  };
  log("claimed", { attempt: job.attempts });
  const [owner] = await db.select({ churchId: sermons.churchId }).from(sermons).where(eq(sermons.id, job.sermonId));

  const heartbeat = setInterval(() => {
    db.update(processingJobs)
      .set({ lockedAt: new Date() })
      .where(and(eq(processingJobs.id, job.id), eq(processingJobs.lockedBy, workerId)))
      .catch((err) => log("heartbeat failed", { error: String(err) }));
  }, HEARTBEAT_MS);
  try {
    const result = await handlers[job.kind].run(job, ctx);
    await completeJob(db, job, result);
    log("succeeded", result);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (ctx.signal.aborted) {
      // Shutting down: the job did not fail. Hand it back so the next worker starts it fresh.
      await releaseJobs(db, workerId, job.id);
      log("released on shutdown", { error: message });
      return true;
    }
    // Show where it broke: the step that was running is marked failed.
    const running = step.steps.find((s) => s.status === "running");
    if (running) await step(running.key, "failed", message).catch(() => {});
    const outcome = await failJob(db, job, err);
    log(outcome, { error: message });
    if (outcome === "failed") await handlers[job.kind].onFailed?.(job, ctx, message);
  } finally {
    clearInterval(heartbeat);
    // The sermon was deleted while this job ran: remove whatever the job wrote after the delete cleaned up.
    if (owner) {
      const [still] = await db.select({ id: sermons.id }).from(sermons).where(eq(sermons.id, job.sermonId));
      if (!still) {
        await storage.removeTree(sermonDir(owner.churchId, job.sermonId));
        log("sermon deleted while running: files removed");
      }
    }
  }
  return true;
}

export async function runWorker(opts: {
  db: Db;
  storage: MediaStorage;
  handlers: JobHandlers;
  workerId: string;
  youtube?: YouTubeApi | null;
  pollMs?: number;
  signal: AbortSignal;
}): Promise<void> {
  // A restart in place (`bun --watch`) or a crash leaves ffmpeg running and the job claimed: stop the
  // orphans, then requeue this worker id's jobs so they start over now instead of after the stale timeout.
  const reaped = await reapOrphans();
  const released = await releaseJobs(opts.db, opts.workerId);
  if (reaped.length || released) console.log(JSON.stringify({ worker: opts.workerId, message: "recovered", reapedPids: reaped, releasedJobs: released }));
  while (!opts.signal.aborted) {
    const worked = await runOnce(opts.db, opts.storage, opts.handlers, opts.workerId, { signal: opts.signal, youtube: opts.youtube ?? null }).catch((err) => {
      console.error("worker loop error", err);
      return false;
    });
    if (!worked) await Bun.sleep(opts.pollMs ?? 1000);
  }
}
