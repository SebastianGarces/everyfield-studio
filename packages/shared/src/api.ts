import { z } from "zod";
import { ClipStatus, JobKind, JobStatus, SermonStatus } from "./domain.ts";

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

export const SermonSummary = z.object({
  id: z.string().uuid(),
  churchId: z.string().uuid(),
  title: z.string(),
  preacher: z.string().nullable(),
  preachedOn: z.string().nullable(), // YYYY-MM-DD
  status: SermonStatus,
  durationSeconds: z.number().nullable(),
  createdAt: z.string(),
});
export type SermonSummary = z.infer<typeof SermonSummary>;

export const SermonListResponse = z.object({ sermons: z.array(SermonSummary) });
export type SermonListResponse = z.infer<typeof SermonListResponse>;

export const CreateSermonInput = z.object({
  churchId: z.string().uuid(),
  title: z.string().trim().min(1).max(200),
  preacher: z.string().trim().max(120).optional(),
  preachedOn: z.iso.date().optional(),
});
export type CreateSermonInput = z.infer<typeof CreateSermonInput>;

/** A clip range in seconds within the master edit. */
export const ClipRange = z
  .object({
    startSeconds: z.number().nonnegative(),
    endSeconds: z.number().positive(),
  })
  .refine((r) => r.endSeconds > r.startSeconds, { message: "endSeconds must be after startSeconds" })
  .refine((r) => r.endSeconds - r.startSeconds <= 180, { message: "reels are at most 180 seconds" });
export type ClipRange = z.infer<typeof ClipRange>;

export const JobSummary = z.object({
  id: z.string().uuid(),
  sermonId: z.string().uuid(),
  kind: JobKind,
  status: JobStatus,
  attempts: z.number().int(),
  lastError: z.string().nullable(),
  createdAt: z.string(),
});
export type JobSummary = z.infer<typeof JobSummary>;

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
