import { bumpers, churches, clips, type Db, processingJobs, type Sermon, sermons } from "@studio/db";
import { ClipRange, CreateSermonInput, type JobSummary, type SermonSummary } from "@studio/shared";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { error, json, readJson, UUID_RE } from "../http.ts";
import { enqueueJob } from "../jobs/queue.ts";
import { sermonKey, type MediaStorage } from "../media/storage.ts";

export function toSermonSummary(s: Sermon): SermonSummary {
  return {
    id: s.id,
    churchId: s.churchId,
    title: s.title,
    preacher: s.preacher,
    preachedOn: s.preachedOn,
    status: s.status,
    durationSeconds: s.durationSeconds,
    createdAt: s.createdAt.toISOString(),
  };
}

export async function listSermons(db: Db, url: URL): Promise<Response> {
  const churchId = url.searchParams.get("churchId");
  if (churchId && !UUID_RE.test(churchId)) return error(400, "churchId must be a uuid");
  const rows = await db
    .select()
    .from(sermons)
    .where(churchId ? eq(sermons.churchId, churchId) : undefined)
    .orderBy(desc(sermons.createdAt))
    .limit(50);
  return json({ sermons: rows.map(toSermonSummary) });
}

export async function createSermon(db: Db, req: Request): Promise<Response> {
  const input = await readJson(req, CreateSermonInput);
  if (!input.ok) return input.response;
  const [church] = await db.select({ id: churches.id }).from(churches).where(eq(churches.id, input.data.churchId));
  if (!church) return error(404, "church not found");
  const [row] = await db
    .insert(sermons)
    .values({ churchId: church.id, title: input.data.title, preacher: input.data.preacher, preachedOn: input.data.preachedOn })
    .returning();
  return json(toSermonSummary(row!), { status: 201 });
}

const UploadQuery = z.object({
  openingBumperId: z.string().uuid().optional(),
  closingBumperId: z.string().uuid().optional(),
});

/**
 * Raw sermon upload: the request body is the video file (streamed to storage, not buffered as JSON).
 * Optional `?openingBumperId=&closingBumperId=` pick bumpers. Enqueues auto_edit idempotently per upload.
 */
export async function uploadSermon(db: Db, storage: MediaStorage, sermonId: string, req: Request, url: URL): Promise<Response> {
  if (!req.body) return error(400, "request body must be the video file");
  const query = UploadQuery.safeParse(Object.fromEntries(url.searchParams));
  if (!query.success) return error(422, "invalid bumper ids", query.error.issues);
  const [sermon] = await db.select().from(sermons).where(eq(sermons.id, sermonId));
  if (!sermon) return error(404, "sermon not found");

  for (const id of [query.data.openingBumperId, query.data.closingBumperId]) {
    if (!id) continue;
    const [b] = await db.select({ id: bumpers.id }).from(bumpers).where(and(eq(bumpers.id, id), eq(bumpers.churchId, sermon.churchId)));
    if (!b) return error(404, `bumper ${id} not found for this church`);
  }

  const uploadId = crypto.randomUUID();
  const ext = (req.headers.get("content-type") ?? "").includes("quicktime") ? "mov" : "mp4";
  const key = sermonKey(sermon.churchId, sermon.id, `raw-${uploadId}.${ext}`);
  const { bytes } = await storage.write(key, req.body);
  if (bytes === 0) return error(400, "uploaded file is empty");

  await db
    .update(sermons)
    .set({
      rawStorageKey: key,
      status: "uploaded",
      openingBumperId: query.data.openingBumperId ?? null,
      closingBumperId: query.data.closingBumperId ?? null,
    })
    .where(eq(sermons.id, sermon.id));
  const { job } = await enqueueJob(db, { sermonId: sermon.id, kind: "auto_edit", idempotencyKey: `auto_edit:${sermon.id}:${uploadId}` });
  return json({ sermonId: sermon.id, rawStorageKey: key, bytes, jobId: job.id }, { status: 202 });
}

export async function listJobs(db: Db, sermonId: string): Promise<Response> {
  const rows = await db.select().from(processingJobs).where(eq(processingJobs.sermonId, sermonId)).orderBy(desc(processingJobs.createdAt));
  const jobs: JobSummary[] = rows.map((j) => ({
    id: j.id,
    sermonId: j.sermonId,
    kind: j.kind,
    status: j.status,
    attempts: j.attempts,
    lastError: j.lastError,
    createdAt: j.createdAt.toISOString(),
  }));
  return json({ jobs });
}

const CreateClipInput = z.object({ title: z.string().trim().min(1).max(120) }).and(ClipRange);

/** Request a 9:16 reel for a range of the master edit. Same range twice → same job. */
export async function createClip(db: Db, sermonId: string, req: Request): Promise<Response> {
  const input = await readJson(req, CreateClipInput);
  if (!input.ok) return input.response;
  const [sermon] = await db.select().from(sermons).where(eq(sermons.id, sermonId));
  if (!sermon) return error(404, "sermon not found");
  if (sermon.durationSeconds != null && input.data.endSeconds > sermon.durationSeconds) {
    return error(422, "clip ends after the sermon");
  }
  const [clip] = await db
    .insert(clips)
    .values({ sermonId, title: input.data.title, startSeconds: input.data.startSeconds, endSeconds: input.data.endSeconds })
    .returning();
  const { job } = await enqueueJob(db, { sermonId, clipId: clip!.id, kind: "reel_render", idempotencyKey: `reel_render:${clip!.id}` });
  return json({ clipId: clip!.id, jobId: job.id }, { status: 202 });
}
