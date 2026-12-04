import { type Db, type DbTx, type NewProcessingJob, type ProcessingJob, processingJobs } from "@studio/db";
import type { JobKind } from "@studio/shared";
import { and, eq, sql } from "drizzle-orm";
import { NonRetryableError } from "./errors.ts";

export interface EnqueueInput {
  sermonId: string;
  clipId?: string | null;
  kind: JobKind;
  /** Same key = same job. Enqueueing twice returns the existing row instead of a duplicate. */
  idempotencyKey: string;
  payload?: Record<string, unknown>;
  maxAttempts?: number;
  steps?: NewProcessingJob["steps"];
}

export async function enqueueJob(db: Db | DbTx, input: EnqueueInput): Promise<{ job: ProcessingJob; created: boolean }> {
  const values: NewProcessingJob = {
    sermonId: input.sermonId,
    clipId: input.clipId ?? null,
    kind: input.kind,
    idempotencyKey: input.idempotencyKey,
    payload: input.payload ?? {},
    maxAttempts: input.maxAttempts ?? 3,
    steps: input.steps ?? [],
  };
  const [inserted] = await db.insert(processingJobs).values(values).onConflictDoNothing({ target: processingJobs.idempotencyKey }).returning();
  if (inserted) return { job: inserted, created: true };
  const [existing] = await db.select().from(processingJobs).where(eq(processingJobs.idempotencyKey, input.idempotencyKey));
  if (!existing) throw new Error(`enqueueJob: conflict on ${input.idempotencyKey} but no row found`);
  return { job: existing, created: false };
}

/**
 * Atomically claim the oldest runnable job. Concurrent workers never get the same row (SKIP LOCKED).
 * Jobs stuck in `running` past `staleAfterSeconds` (crashed worker) are reclaimable.
 */
export async function claimNextJob(db: Db, workerId: string, staleAfterSeconds = 15 * 60): Promise<ProcessingJob | null> {
  const rows = await db.execute<{ id: string }>(sql`
    UPDATE ${processingJobs}
    SET status = 'running', attempts = attempts + 1, locked_by = ${workerId}, locked_at = now(), updated_at = now()
    WHERE id = (
      SELECT id FROM ${processingJobs}
      WHERE (status = 'queued' AND run_after <= now())
         OR (status = 'running' AND locked_at < now() - make_interval(secs => ${staleAfterSeconds}))
      ORDER BY run_after, created_at
      FOR UPDATE SKIP LOCKED
      LIMIT 1
    )
    RETURNING id
  `);
  const id = rows[0]?.id;
  if (!id) return null;
  const [job] = await db.select().from(processingJobs).where(eq(processingJobs.id, id));
  return job ?? null;
}

export async function completeJob(db: Db, job: ProcessingJob, result: Record<string, unknown>): Promise<void> {
  await db
    .update(processingJobs)
    .set({ status: "succeeded", result, lockedBy: null, lockedAt: null, finishedAt: new Date(), lastError: null })
    .where(and(eq(processingJobs.id, job.id), eq(processingJobs.status, "running")));
}

/**
 * Retry with exponential backoff while attempts remain; otherwise mark failed (terminal). A NonRetryableError
 * fails at once.
 */
export async function failJob(db: Db, job: ProcessingJob, err: unknown, now: Date = new Date()): Promise<"retrying" | "failed"> {
  const message = err instanceof Error ? err.message : String(err);
  const retry = job.attempts < job.maxAttempts && !(err instanceof NonRetryableError);
  const backoffSeconds = 2 ** job.attempts * 15;
  await db
    .update(processingJobs)
    .set(
      retry
        ? { status: "queued" as const, lastError: message, lockedBy: null, lockedAt: null, runAfter: new Date(now.getTime() + backoffSeconds * 1000) }
        : { status: "failed", lastError: message, lockedBy: null, lockedAt: null, finishedAt: now },
    )
    .where(and(eq(processingJobs.id, job.id), eq(processingJobs.status, "running")));
  return retry ? "retrying" : "failed";
}

/**
 * Give a claimed job back to the queue without spending an attempt: the worker is shutting down, not failing.
 * With `jobId` omitted, releases every job this worker id holds (on startup: an earlier incarnation of this
 * process, e.g. before a `bun --watch` reload, kept the same id and left them running).
 */
export async function releaseJobs(db: Db, workerId: string, jobId?: string): Promise<number> {
  const rows = await db
    .update(processingJobs)
    .set({ status: "queued", attempts: sql`greatest(${processingJobs.attempts} - 1, 0)`, lockedBy: null, lockedAt: null, runAfter: sql`now()` }) // the database clock, which claims compare against
    .where(and(eq(processingJobs.status, "running"), eq(processingJobs.lockedBy, workerId), jobId ? eq(processingJobs.id, jobId) : undefined))
    .returning({ id: processingJobs.id });
  return rows.length;
}

/**
 * Enqueue, or, when the job under this key already failed for good, queue it again from the start: the
 * explicit "try again" click. A queued, running or succeeded job is returned as it is.
 */
export async function enqueueOrRetry(db: Db | DbTx, input: EnqueueInput): Promise<{ job: ProcessingJob; created: boolean }> {
  const out = await enqueueJob(db, input);
  if (out.created || out.job.status !== "failed") return out;
  const [again] = await db
    .update(processingJobs)
    .set({ status: "queued", attempts: 0, lastError: null, finishedAt: null, lockedBy: null, lockedAt: null, runAfter: new Date(), steps: input.steps ?? [], payload: input.payload ?? out.job.payload })
    .where(and(eq(processingJobs.id, out.job.id), eq(processingJobs.status, "failed")))
    .returning();
  return { job: again ?? out.job, created: Boolean(again) };
}
