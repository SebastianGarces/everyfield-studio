import { type Db, type ProcessingJob, processingJobs } from "@studio/db";
import { JOB_STEPS, type JobKind, type JobStep } from "@studio/shared";
import { and, eq } from "drizzle-orm";
import type { JobContext } from "./types.ts";

/** Every step pending: what a freshly enqueued (or retried) job of this kind shows. */
export function pendingSteps(kind: JobKind): JobStep[] {
  return JOB_STEPS[kind].map((s) => ({ key: s.key, status: "pending", detail: null }));
}

/**
 * Step tracker for one claimed job. Each write also refreshes `locked_at`, so a long render keeps its claim.
 * Writes are guarded by `locked_by`, so a worker that lost its claim cannot overwrite the new owner's steps.
 */
export function stepTracker(db: Db, job: ProcessingJob, workerId: string, minIntervalMs = 1000): JobContext["step"] & { steps: JobStep[] } {
  const steps = pendingSteps(job.kind);
  let lastWrite = 0;
  const step = (async (key, status, detail = null) => {
    const s = steps.find((x) => x.key === key);
    if (!s) throw new Error(`${job.kind} has no step "${key}"`);
    const progressOnly = s.status === status && status === "running";
    s.status = status;
    s.detail = detail;
    const now = Date.now();
    if (progressOnly && now - lastWrite < minIntervalMs) return;
    lastWrite = now;
    await db
      .update(processingJobs)
      .set({ steps: steps.map((x) => ({ ...x })), lockedAt: new Date() })
      .where(and(eq(processingJobs.id, job.id), eq(processingJobs.lockedBy, workerId)));
  }) as JobContext["step"] & { steps: JobStep[] };
  step.steps = steps;
  return step;
}
