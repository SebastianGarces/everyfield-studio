import type { Db, ProcessingJob } from "@studio/db";
import type { JobKind, StepStatus } from "@studio/shared";
import type { AiBackendSource } from "../ai/model.ts";
import type { AlignerSource } from "../clips/aligner.ts";
import type { TranscriberSource } from "../edit/transcriber.ts";
import type { YouTubeApi } from "../youtube/google.ts";
import type { MediaStorage } from "../media/storage.ts";

export interface JobContext {
  db: Db;
  storage: MediaStorage;
  log: (message: string, fields?: Record<string, unknown>) => void;
  /** Google endpoints and app credentials for YouTube uploads (null when not configured). */
  youtube: YouTubeApi | null;
  /** Speech-to-text for clip captions (the local whisper.cpp unless a test supplies one). */
  transcriber: TranscriberSource;
  /** Forced aligner for clip caption timing (the local wav2vec2 install, or none), unless a test supplies one. */
  aligner: AlignerSource;
  /**
   * The language-model backend for the clip judge and publishing copy (null when off). The local Claude CLI unless a
   * test supplies one. Handlers wrap it with `metered()` so every call is recorded in `ai_usage`.
   */
  ai: AiBackendSource;
  /** Record a step's status on the job row (the UI polls it). Progress-only updates are throttled. */
  step: (key: string, status: StepStatus, detail?: string | null) => Promise<void>;
  /** Aborted when the worker shuts down: pass it to every child process so none outlives the job. */
  signal: AbortSignal;
}

/** A handler does the work and returns a JSON result stored on the job row. Throw to fail/retry; throw a NonRetryableError to fail at once. */
export type JobHandler = (job: ProcessingJob, ctx: JobContext) => Promise<Record<string, unknown>>;

/** Runs once a job has failed for good (no attempts left), e.g. to mark its sermon failed. */
export type JobFailureHook = (job: ProcessingJob, ctx: JobContext, error: string) => Promise<void>;

export interface JobKindHandler {
  run: JobHandler;
  onFailed?: JobFailureHook;
}

export type JobHandlers = Record<JobKind, JobKindHandler>;
