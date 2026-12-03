import type { Db, ProcessingJob } from "@studio/db";
import type { JobKind } from "@studio/shared";
import type { MediaStorage } from "../media/storage.ts";

export interface JobContext {
  db: Db;
  storage: MediaStorage;
  log: (message: string, fields?: Record<string, unknown>) => void;
}

/** A handler does the work and returns a JSON result stored on the job row. Throw to fail/retry. */
export type JobHandler = (job: ProcessingJob, ctx: JobContext) => Promise<Record<string, unknown>>;

export type JobHandlers = Record<JobKind, JobHandler>;
