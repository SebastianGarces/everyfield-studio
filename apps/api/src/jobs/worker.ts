import type { Db } from "@studio/db";
import type { MediaStorage } from "../media/storage.ts";
import { claimNextJob, completeJob, failJob } from "./queue.ts";
import type { JobContext, JobHandlers } from "./types.ts";

/** Claim and run one job. Returns false when the queue is empty. */
export async function runOnce(db: Db, storage: MediaStorage, handlers: JobHandlers, workerId: string): Promise<boolean> {
  const job = await claimNextJob(db, workerId);
  if (!job) return false;
  const log: JobContext["log"] = (message, fields) =>
    console.log(JSON.stringify({ at: new Date().toISOString(), worker: workerId, job: job.id, kind: job.kind, message, ...fields }));
  log("claimed", { attempt: job.attempts });
  try {
    const result = await handlers[job.kind](job, { db, storage, log });
    await completeJob(db, job, result);
    log("succeeded");
  } catch (err) {
    const outcome = await failJob(db, job, err);
    log(outcome, { error: err instanceof Error ? err.message : String(err) });
  }
  return true;
}

export async function runWorker(opts: {
  db: Db;
  storage: MediaStorage;
  handlers: JobHandlers;
  workerId: string;
  pollMs?: number;
  signal: AbortSignal;
}): Promise<void> {
  while (!opts.signal.aborted) {
    const worked = await runOnce(opts.db, opts.storage, opts.handlers, opts.workerId).catch((err) => {
      console.error("worker loop error", err);
      return false;
    });
    if (!worked) await new Promise((r) => setTimeout(r, opts.pollMs ?? 1000));
  }
}
