import { z } from "zod";

/**
 * Slice 1 domain vocabulary, shared by the DB schema, the API and the web app.
 * The DB enums in @studio/db are built from these tuples so the two never drift.
 */

export const SERMON_STATUSES = [
  "uploaded", // raw file stored, nothing processed yet
  "processing", // at least one job running
  "ready", // auto-edit done, outputs available
  "failed",
] as const;
export const SermonStatus = z.enum(SERMON_STATUSES);
export type SermonStatus = z.infer<typeof SermonStatus>;

export const JOB_KINDS = [
  "auto_edit", // stitch bumpers + trim/normalize the raw sermon into the master edit
  "youtube_upload", // publish the master edit to YouTube
  "podcast_publish", // extract audio, add an item to the church's podcast RSS feed
  "reel_render", // render a 9:16 vertical clip for download
] as const;
export const JobKind = z.enum(JOB_KINDS);
export type JobKind = z.infer<typeof JobKind>;

export const JOB_STATUSES = ["queued", "running", "succeeded", "failed", "cancelled"] as const;
export const JobStatus = z.enum(JOB_STATUSES);
export type JobStatus = z.infer<typeof JobStatus>;

export const TERMINAL_JOB_STATUSES: readonly JobStatus[] = ["succeeded", "failed", "cancelled"];

/** Legal job state transitions. Anything not listed is refused. */
const JOB_TRANSITIONS: Record<JobStatus, readonly JobStatus[]> = {
  queued: ["running", "cancelled"],
  running: ["succeeded", "failed", "queued" /* retry after failure with attempts left */, "cancelled"],
  succeeded: [],
  failed: ["queued" /* manual retry */],
  cancelled: [],
};

export function canTransitionJob(from: JobStatus, to: JobStatus): boolean {
  return JOB_TRANSITIONS[from].includes(to);
}

export const CLIP_STATUSES = ["pending", "rendering", "ready", "failed"] as const;
export const ClipStatus = z.enum(CLIP_STATUSES);
export type ClipStatus = z.infer<typeof ClipStatus>;

export const BUMPER_POSITIONS = ["opening", "closing"] as const;
export const BumperPosition = z.enum(BUMPER_POSITIONS);
export type BumperPosition = z.infer<typeof BumperPosition>;

/** Vertical reels are always 9:16. */
export const REEL_ASPECT = { width: 1080, height: 1920 } as const;
