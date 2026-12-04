import { type Bumper, bumpers, churches, clips, type Db, type ProcessingJob, processingJobs, type Sermon, sermons } from "@studio/db";
import {
  type BumperPosition,
  ClipRange,
  CreateSermonInput,
  type JobSummary,
  type SermonDetail,
  type SermonSummary,
  StartEditInput,
} from "@studio/shared";
import { desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { error, json, readJson, UUID_RE } from "../http.ts";
import type { AutoEditPayload } from "../jobs/handlers/auto-edit.ts";
import { enqueueJob } from "../jobs/queue.ts";
import { pendingSteps } from "../jobs/steps.ts";
import { probe } from "../media/ffmpeg.ts";
import type { MediaStorage } from "../media/storage.ts";
import { findUpload } from "./uploads.ts";

/** Same-origin path for a stored file; the web app proxies `/media/*` to this API. */
export const mediaPath = (key: string) => `/media/${key.split("/").map(encodeURIComponent).join("/")}`;

export const editJobKey = (sermonId: string, revision: number) => `auto_edit:${sermonId}:r${revision}`;

export function toSermonSummary(s: Sermon): SermonSummary {
  return {
    id: s.id,
    churchId: s.churchId,
    title: s.title,
    preacher: s.preacher,
    preachedOn: s.preachedOn,
    status: s.status,
    rawDurationSeconds: s.rawDurationSeconds,
    durationSeconds: s.durationSeconds,
    hasOpeningClip: s.openingBumperId != null,
    hasClosingClip: s.closingBumperId != null,
    createdAt: s.createdAt.toISOString(),
  };
}

export function toJobSummary(j: ProcessingJob): JobSummary {
  return {
    id: j.id,
    sermonId: j.sermonId,
    kind: j.kind,
    status: j.status,
    attempts: j.attempts,
    maxAttempts: j.maxAttempts,
    lastError: j.lastError,
    steps: j.kind === "auto_edit" && j.steps.length === 0 ? pendingSteps() : j.steps,
    createdAt: j.createdAt.toISOString(),
    finishedAt: j.finishedAt?.toISOString() ?? null,
  };
}

export async function listChurches(db: Db): Promise<Response> {
  const rows = await db.select({ id: churches.id, name: churches.name, slug: churches.slug }).from(churches).orderBy(churches.createdAt);
  return json({ churches: rows });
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

/**
 * Create a sermon from finished uploads: the raw service and optional opening/closing clips.
 * Idempotent per raw upload: a second call with the same `rawUploadId` returns the sermon the first made.
 */
export async function createSermon(db: Db, storage: MediaStorage, req: Request): Promise<Response> {
  const input = await readJson(req, CreateSermonInput);
  if (!input.ok) return input.response;
  const data = input.data;
  const [church] = await db.select({ id: churches.id }).from(churches).where(eq(churches.id, data.churchId));
  if (!church) return error(404, "church not found");

  const raw = await findUpload(storage, data.rawUploadId);
  if (!raw) return error(404, "The sermon video hasn't finished uploading.");
  const [existing] = await db.select().from(sermons).where(eq(sermons.rawStorageKey, raw.key));
  if (existing) return json(toSermonSummary(existing), { status: 200 });

  const rawProbe = await probe(storage.pathFor(raw.key));
  if (!rawProbe.video) return error(422, "The sermon file has no video track.");
  if (!rawProbe.hasAudio) return error(422, "The sermon video has no sound, so it can't be edited.");

  const clipsIn: { position: BumperPosition; uploadId: string }[] = [];
  if (data.openingUploadId) clipsIn.push({ position: "opening", uploadId: data.openingUploadId });
  if (data.closingUploadId) clipsIn.push({ position: "closing", uploadId: data.closingUploadId });
  const clipRows: (typeof bumpers.$inferInsert)[] = [];
  for (const c of clipsIn) {
    const found = await findUpload(storage, c.uploadId);
    if (!found) return error(404, `The ${c.position} clip hasn't finished uploading.`);
    const p = await probe(storage.pathFor(found.key));
    if (!p.video) return error(422, `The ${c.position} clip has no video track.`);
    clipRows.push({
      churchId: church.id,
      position: c.position,
      name: `${c.position === "opening" ? "Opening" : "Closing"} clip`,
      storageKey: found.key,
      durationSeconds: p.video.durationSeconds ?? p.durationSeconds,
      hasAudio: p.hasAudio,
    });
  }

  const sermon = await db.transaction(async (tx) => {
    let saved: Bumper[] = [];
    if (clipRows.length) {
      await tx.insert(bumpers).values(clipRows).onConflictDoNothing({ target: bumpers.storageKey });
      saved = await tx.select().from(bumpers).where(inArray(bumpers.storageKey, clipRows.map((c) => c.storageKey)));
    }
    const idFor = (position: BumperPosition) => saved.find((b) => b.position === position)?.id ?? null;
    const [inserted] = await tx
      .insert(sermons)
      .values({
        churchId: church.id,
        title: data.title,
        preacher: data.preacher,
        preachedOn: data.preachedOn,
        status: "uploaded",
        rawStorageKey: raw.key,
        rawBytes: storage.file(raw.key).size,
        rawDurationSeconds: rawProbe.durationSeconds,
        openingBumperId: idFor("opening"),
        closingBumperId: idFor("closing"),
      })
      .onConflictDoNothing({ target: sermons.rawStorageKey })
      .returning();
    if (inserted) return { row: inserted, created: true };
    const [again] = await tx.select().from(sermons).where(eq(sermons.rawStorageKey, raw.key));
    return { row: again!, created: false };
  });
  return json(toSermonSummary(sermon.row), { status: sermon.created ? 201 : 200 });
}

export async function getSermon(db: Db, sermonId: string): Promise<Response> {
  const [s] = await db.select().from(sermons).where(eq(sermons.id, sermonId));
  if (!s) return error(404, "sermon not found");
  const ids = [s.openingBumperId, s.closingBumperId].filter((id): id is string => Boolean(id));
  const clipRows = ids.length ? await db.select().from(bumpers).where(inArray(bumpers.id, ids)) : [];
  const clipInfo = (id: string | null) => {
    const b = clipRows.find((r) => r.id === id);
    return b ? { durationSeconds: b.durationSeconds, url: mediaPath(b.storageKey) } : null;
  };
  const [job] = s.editRevision
    ? await db.select().from(processingJobs).where(eq(processingJobs.idempotencyKey, editJobKey(s.id, s.editRevision)))
    : [];
  const detail: SermonDetail = {
    ...toSermonSummary(s),
    editRevision: s.editRevision,
    rawUrl: s.rawStorageKey ? mediaPath(s.rawStorageKey) : null,
    masterUrl: s.masterStorageKey ? mediaPath(s.masterStorageKey) : null,
    opening: clipInfo(s.openingBumperId),
    closing: clipInfo(s.closingBumperId),
    sermonStartSeconds: s.sermonStartSeconds,
    sermonEndSeconds: s.sermonEndSeconds,
    detectedStartSeconds: s.detectedStartSeconds,
    detectedEndSeconds: s.detectedEndSeconds,
    boundaryMethod: s.boundaryMethod,
    timeline: s.timeline ?? [],
    report: s.editReport,
    editJob: job ? toJobSummary(job) : null,
  };
  return json(detail);
}

/**
 * `POST /api/sermons/:id/edit`. Starts an edit (or, with times, a re-render after a nudge). Nothing is
 * published: the edit only produces the master for preview.
 *
 * Guarded by `baseRevision`: the revision moves forward once per accepted request, so a double click or a
 * second tab gets the job already started instead of a duplicate.
 */
export async function startEdit(db: Db, sermonId: string, req: Request): Promise<Response> {
  const input = await readJson(req, StartEditInput);
  if (!input.ok) return input.response;
  const { baseRevision, startSeconds, endSeconds } = input.data;
  const nudge = startSeconds !== undefined && endSeconds !== undefined;

  const outcome = await db.transaction(async (tx) => {
    const [s] = await tx.select().from(sermons).where(eq(sermons.id, sermonId)).for("update");
    if (!s) return { error: error(404, "sermon not found") };
    if (!s.rawStorageKey) return { error: error(409, "This sermon has no video yet.") };
    if (s.editRevision !== baseRevision) {
      const [job] = await tx.select().from(processingJobs).where(eq(processingJobs.idempotencyKey, editJobKey(s.id, s.editRevision)));
      return { job, revision: s.editRevision, created: false };
    }
    if (nudge) {
      if (!s.analysisStorageKey) return { error: error(409, "Edit the sermon once before moving its start or end.") };
      if (s.rawDurationSeconds != null && endSeconds > s.rawDurationSeconds + 0.5) {
        return { error: error(422, "The end is after the recording finishes.") };
      }
    }
    const revision = s.editRevision + 1;
    await tx
      .update(sermons)
      .set({
        editRevision: revision,
        status: "processing",
        ...(nudge ? { sermonStartSeconds: startSeconds, sermonEndSeconds: Math.min(endSeconds, s.rawDurationSeconds ?? endSeconds) } : {}),
      })
      .where(eq(sermons.id, s.id));
    const payload: AutoEditPayload = { revision, reanalyze: !nudge };
    const { job } = await enqueueJob(tx, {
      sermonId: s.id,
      kind: "auto_edit",
      idempotencyKey: editJobKey(s.id, revision),
      payload: { ...payload },
      maxAttempts: 2,
      steps: pendingSteps(),
    });
    return { job, revision, created: true };
  });
  if ("error" in outcome) return outcome.error!;
  return json(
    { revision: outcome.revision, job: outcome.job ? toJobSummary(outcome.job) : null },
    { status: outcome.created ? 202 : 200 },
  );
}

export async function listJobs(db: Db, sermonId: string): Promise<Response> {
  const rows = await db.select().from(processingJobs).where(eq(processingJobs.sermonId, sermonId)).orderBy(desc(processingJobs.createdAt));
  return json({ jobs: rows.map(toJobSummary) });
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
