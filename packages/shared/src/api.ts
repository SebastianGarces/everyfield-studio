import { z } from "zod";
import { ClipStatus, EditStepKey, JobKind, JobStatus, SermonStatus, StepStatus } from "./domain.ts";

/** Wire contracts for the Bun API. Dates travel as ISO strings. */

export const HealthResponse = z.object({
  status: z.enum(["ok", "degraded"]),
  db: z.object({
    ok: z.boolean(),
    latencyMs: z.number().nullable(),
    error: z.string().optional(),
  }),
  version: z.string(),
  time: z.string(),
});
export type HealthResponse = z.infer<typeof HealthResponse>;

export const ChurchSummary = z.object({ id: z.string().uuid(), name: z.string(), slug: z.string() });
export type ChurchSummary = z.infer<typeof ChurchSummary>;
export const ChurchListResponse = z.object({ churches: z.array(ChurchSummary) });
export type ChurchListResponse = z.infer<typeof ChurchListResponse>;

export const SermonSummary = z.object({
  id: z.string().uuid(),
  churchId: z.string().uuid(),
  title: z.string(),
  preacher: z.string().nullable(),
  preachedOn: z.string().nullable(), // YYYY-MM-DD
  status: SermonStatus,
  /** Length of the raw upload, from ffprobe. */
  rawDurationSeconds: z.number().nullable(),
  /** Length of the edited sermon, once rendered. */
  durationSeconds: z.number().nullable(),
  hasOpeningClip: z.boolean(),
  hasClosingClip: z.boolean(),
  createdAt: z.string(),
});
export type SermonSummary = z.infer<typeof SermonSummary>;

export const SermonListResponse = z.object({ sermons: z.array(SermonSummary) });
export type SermonListResponse = z.infer<typeof SermonListResponse>;

/** One streamed file upload (`PUT /api/uploads/:uploadId`), probed with ffprobe. */
export const UploadResult = z.object({
  uploadId: z.string().uuid(),
  bytes: z.number().int().positive(),
  durationSeconds: z.number(),
  hasAudio: z.boolean(),
  video: z.object({ width: z.number(), height: z.number() }).nullable(),
});
export type UploadResult = z.infer<typeof UploadResult>;

/** Create a sermon from finished uploads. Idempotent per `rawUploadId`. */
export const CreateSermonInput = z.object({
  churchId: z.string().uuid(),
  title: z.string().trim().min(1).max(200),
  preacher: z.string().trim().max(120).optional(),
  preachedOn: z.iso.date().optional(),
  rawUploadId: z.string().uuid(),
  openingUploadId: z.string().uuid().optional(),
  closingUploadId: z.string().uuid().optional(),
});
export type CreateSermonInput = z.infer<typeof CreateSermonInput>;

/**
 * Start an edit. Without times it runs the whole pipeline (fresh analysis). With times it re-runs only the
 * trim and stitch with the sermon moved to [startSeconds, endSeconds] of the raw recording.
 * `baseRevision` is the edit revision the user saw: a double click or a stale tab gets the existing job back.
 */
export const StartEditInput = z
  .object({
    baseRevision: z.number().int().nonnegative(),
    startSeconds: z.number().nonnegative().optional(),
    endSeconds: z.number().positive().optional(),
  })
  .refine((v) => (v.startSeconds === undefined) === (v.endSeconds === undefined), { message: "send both startSeconds and endSeconds, or neither" })
  .refine((v) => v.startSeconds === undefined || v.endSeconds! - v.startSeconds >= 5, { message: "the sermon must be at least 5 seconds long" });
export type StartEditInput = z.infer<typeof StartEditInput>;

export const JobStep = z.object({ key: EditStepKey, status: StepStatus, detail: z.string().nullable() });
export type JobStep = z.infer<typeof JobStep>;

export const JobSummary = z.object({
  id: z.string().uuid(),
  sermonId: z.string().uuid(),
  kind: JobKind,
  status: JobStatus,
  attempts: z.number().int(),
  maxAttempts: z.number().int(),
  lastError: z.string().nullable(),
  steps: z.array(JobStep),
  createdAt: z.string(),
  finishedAt: z.string().nullable(),
});
export type JobSummary = z.infer<typeof JobSummary>;

export const TIMELINE_KINDS = ["speech", "music", "silence"] as const;
/** A stretch of the raw recording, for the timeline under the nudge controls. */
export const TimelineRegion = z.object({ kind: z.enum(TIMELINE_KINDS), startSeconds: z.number(), endSeconds: z.number() });
export type TimelineRegion = z.infer<typeof TimelineRegion>;

export const BOUNDARY_METHODS = ["audio", "audio+transcript", "whole-recording", "manual"] as const;
export const BoundaryMethod = z.enum(BOUNDARY_METHODS);
export type BoundaryMethod = z.infer<typeof BoundaryMethod>;

/** What the last finished edit did, in numbers a person can check. */
export const EditReport = z.object({
  revision: z.number().int(),
  rawDurationSeconds: z.number(),
  sermonStartSeconds: z.number(),
  sermonEndSeconds: z.number(),
  boundaryMethod: BoundaryMethod,
  transcriber: z.string().nullable(),
  pausesShortened: z.number().int(),
  pauseSecondsRemoved: z.number(),
  inputLoudnessLufs: z.number().nullable(),
  targetLoudnessLufs: z.number(),
  openingClipSeconds: z.number().nullable(),
  closingClipSeconds: z.number().nullable(),
  outputDurationSeconds: z.number(),
});
export type EditReport = z.infer<typeof EditReport>;

export const SermonClipInfo = z.object({ durationSeconds: z.number().nullable(), url: z.string() });
export type SermonClipInfo = z.infer<typeof SermonClipInfo>;

export const SermonDetail = SermonSummary.extend({
  editRevision: z.number().int(),
  rawUrl: z.string().nullable(),
  masterUrl: z.string().nullable(),
  opening: SermonClipInfo.nullable(),
  closing: SermonClipInfo.nullable(),
  /** Where the sermon sits in the raw recording: what the next render will use. */
  sermonStartSeconds: z.number().nullable(),
  sermonEndSeconds: z.number().nullable(),
  /** What detection found, before any nudge. */
  detectedStartSeconds: z.number().nullable(),
  detectedEndSeconds: z.number().nullable(),
  boundaryMethod: BoundaryMethod.nullable(),
  timeline: z.array(TimelineRegion),
  report: EditReport.nullable(),
  /** The job for the current edit revision, if one was started. */
  editJob: JobSummary.nullable(),
});
export type SermonDetail = z.infer<typeof SermonDetail>;

/** A clip range in seconds within the master edit. */
export const ClipRange = z
  .object({
    startSeconds: z.number().nonnegative(),
    endSeconds: z.number().positive(),
  })
  .refine((r) => r.endSeconds > r.startSeconds, { message: "endSeconds must be after startSeconds" })
  .refine((r) => r.endSeconds - r.startSeconds <= 180, { message: "reels are at most 180 seconds" });
export type ClipRange = z.infer<typeof ClipRange>;

export const ClipSummary = z.object({
  id: z.string().uuid(),
  sermonId: z.string().uuid(),
  title: z.string(),
  startSeconds: z.number(),
  endSeconds: z.number(),
  status: ClipStatus,
});
export type ClipSummary = z.infer<typeof ClipSummary>;

export const ApiError = z.object({ error: z.string(), details: z.unknown().optional() });
export type ApiError = z.infer<typeof ApiError>;
