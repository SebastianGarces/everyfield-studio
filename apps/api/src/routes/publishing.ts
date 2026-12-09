import { churches, type Clip, clips, type Db, type DbTx, processingJobs, type Sermon, sermons, youtubeConnections, churchSettings } from "@studio/db";
import {
  captionLines,
  checkWindow,
  RedoClipsInput,
  type ClipSummary,
  EditCaptionsInput,
  EditClipPostInput,
  type JobSummary,
  MakeClipsInput,
  needsPublicPostConfirm,
  publicPostConfirmLine,
  youtubeChannelUrl,
  type PostedVideo,
  type YouTubeVisibility,
  PostClipYouTubeInput,
  PublishYouTubeInput,
  type SermonPublishing,
  TrimClipInput,
  trimBounds,
  type Word,
  WriteYouTubeCopyInput,
} from "@studio/shared";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { displayText } from "../clips/captions.ts";
import { clipShowsTitle, toClipLook } from "../clips/caption-look.ts";
import { replaceable } from "../clips/redo.ts";
import type { TranscriberSource } from "../edit/transcriber.ts";
import { error, json, readJson } from "../http.ts";
import { enqueueReel, type MakeClipsPayload, wordsKey } from "../jobs/handlers/make-clips.ts";
import { requestYouTubeCopy, youtubeCopyJobKey } from "../jobs/handlers/youtube-copy.ts";
import type { ClipYouTubeUploadPayload, YouTubeUploadPayload } from "../jobs/handlers/youtube-upload.ts";
import { enqueueOrRetry } from "../jobs/queue.ts";
import { pendingSteps } from "../jobs/steps.ts";
import { run } from "../media/ffmpeg.ts";
import { type MediaStorage, sermonKey } from "../media/storage.ts";
import { watchUrl, YOUTUBE_RECONNECT_MESSAGE, type YouTubeApi } from "../youtube/google.ts";
import { youtubeAccount } from "./connections.ts";
import { feedUrl, podcastJobKey } from "./podcast.ts";
import { mediaPath, toJobSummary } from "./sermons.ts";

export const makeClipsJobKey = (sermonId: string, revision: number) => `make_clips:${sermonId}:r${revision}`;
/** One redo per clip round: a double click, a stale tab or Try again lands on the same job. */
export const redoClipsJobKey = (sermonId: string, revision: number, round: number) => `make_clips:${sermonId}:r${revision}:redo${round}`;
export const youtubeJobKey = (sermonId: string, revision: number) => `youtube_upload:${sermonId}:r${revision}`;
export const clipYouTubeJobKey = (clipId: string, captionRevision: number) => `clip_youtube_upload:${clipId}:c${captionRevision}`;

export interface PublishingDeps {
  db: Db;
  storage: MediaStorage;
  publicBaseUrl: string;
  youtube: YouTubeApi | null;
  transcriber: TranscriberSource;
  /** `STUDIO_PODCAST_OWNER_EMAIL`, used when the church settings have no owner email. */
  podcastOwnerEmail?: string | null;
}

/** `youtubeJob`: the clip's latest Post to YouTube job, which only the sermon page's read looks up. */
export function toClipSummary(c: Clip, youtubeJob: JobSummary | null = null): ClipSummary {
  const url = c.storageKey ? mediaPath(c.storageKey) : null;
  return {
    id: c.id,
    sermonId: c.sermonId,
    title: c.title,
    startSeconds: c.startSeconds,
    endSeconds: c.endSeconds,
    editRevision: c.editRevision,
    status: c.status,
    reason: c.reason,
    captions: c.captions,
    socialCaption: c.socialCaption,
    captionRevision: c.captionRevision,
    url,
    lastError: c.lastError,
    framing: c.framing,
    cropX: c.cropX,
    youtube: c.youtubeVideoId && !c.youtubeUploadUri ? postedVideo(c.youtubeVideoId, c.youtubeTitle ?? c.title, c) : null,
    youtubeJob,
    youtubeUploading: c.youtubeUploadUri != null,
    handEdited: c.handEditedAt != null,
    round: c.round,
    look: toClipLook(c),
  };
}

/** A posted video as the page shows it. Rows posted before visibility existed were Private. */
function postedVideo(
  id: string,
  title: string,
  row: { youtubeVisibility: YouTubeVisibility | null; youtubePublishAt: Date | null; youtubeChannelId: string | null; youtubeChannelTitle: string | null },
): PostedVideo {
  return {
    id,
    url: watchUrl(id),
    title,
    visibility: row.youtubeVisibility ?? "private",
    publishAt: row.youtubePublishAt?.toISOString() ?? null,
    channel: row.youtubeChannelId ? { title: row.youtubeChannelTitle ?? row.youtubeChannelId, url: youtubeChannelUrl(row.youtubeChannelId) } : null,
  };
}

/** Publish on must leave YouTube time to take the upload: at least this far ahead. */
export const MIN_SCHEDULE_LEAD_MS = 5 * 60_000;

/** A refusal for a Publish on time that is too soon or past, or null when it is fine (or not set). */
export function scheduleProblem(publishAt: string | null, now = Date.now()): Response | null {
  if (!publishAt) return null;
  if (new Date(publishAt).getTime() - now < MIN_SCHEDULE_LEAD_MS) return error(422, "Pick a Publish on time at least 5 minutes from now.");
  return null;
}

async function jobByKey(db: Db, key: string) {
  const [j] = await db.select().from(processingJobs).where(eq(processingJobs.idempotencyKey, key));
  return j ? toJobSummary(j) : null;
}

/** Clips, YouTube and podcast state for the sermon page. */
export async function publishingState(deps: PublishingDeps, s: Sermon): Promise<SermonPublishing> {
  const { db } = deps;
  const rev = s.editRevision;
  const [clipRows, transcriber, conn, church, settings] = await Promise.all([
    db.select().from(clips).where(eq(clips.sermonId, s.id)).orderBy(desc(clips.editRevision), asc(clips.startSeconds)),
    deps.transcriber(),
    db.select().from(youtubeConnections).where(eq(youtubeConnections.churchId, s.churchId)).then((r) => r[0]),
    db.select().from(churches).where(eq(churches.id, s.churchId)).then((r) => r[0]!),
    db.select().from(churchSettings).where(eq(churchSettings.churchId, s.churchId)).then((r) => r[0]),
  ]);
  // The most recent publish job of each kind (any revision), so a running upload of the last edit still shows.
  const latest = async (kind: "youtube_upload" | "podcast_publish") => {
    const [j] = await db
      .select()
      .from(processingJobs)
      .where(and(eq(processingJobs.sermonId, s.id), eq(processingJobs.kind, kind)))
      .orderBy(desc(processingJobs.createdAt))
      .limit(1);
    return j ? toJobSummary(j) : null;
  };
  const ytJob = await latest("youtube_upload");
  // Each clip's latest Post to YouTube job: the newest per clip id wins.
  const clipJobs = new Map<string, JobSummary>();
  const clipJobRows = await db
    .select()
    .from(processingJobs)
    .where(and(eq(processingJobs.sermonId, s.id), eq(processingJobs.kind, "clip_youtube_upload")))
    .orderBy(asc(processingJobs.createdAt));
  for (const j of clipJobRows) clipJobs.set(String(j.payload.clipId), toJobSummary(j));
  const clipsJob = rev ? await latestMakeClipsJob(db, s.id, rev) : null;
  const redo = clipsJob ? (clipsJob.payload as unknown as MakeClipsPayload).redo : undefined;
  return {
    clips: {
      transcriber: transcriber?.name ?? null,
      job: clipsJob ? toJobSummary(clipsJob) : null,
      clips: clipRows.map((c) => toClipSummary(c, clipJobs.get(c.id) ?? null)),
      round: s.clipRound,
      redo: redo ? { clipId: redo.clipId ?? null } : null,
    },
    youtube: {
      configured: deps.youtube != null,
      redirectUri: deps.youtube?.redirectUri ?? null,
      account: conn ? youtubeAccount(conn) : null,
      job: ytJob,
      suggestion:
        s.youtubeSuggestion && s.youtubeSuggestion.editRevision === rev
          ? { title: s.youtubeSuggestion.title, description: s.youtubeSuggestion.description, by: s.youtubeSuggestion.by }
          : null,
      copyJob: rev ? await jobByKey(db, youtubeCopyJobKey(s.id, rev)) : null,
      needsReconnect: ytJob?.status === "failed" && (ytJob.lastError ?? "").includes(YOUTUBE_RECONNECT_MESSAGE),
      problem: deps.youtube && !conn ? (settings?.youtubeConnectProblem ?? null) : null,
      thumbnail: s.youtubeThumbnailKey ? { url: mediaPath(s.youtubeThumbnailKey), frameSeconds: s.youtubeThumbnailFrameSeconds } : null,
      thumbnailResult:
        s.youtubeVideoId && !s.youtubeUploadUri && (s.youtubeThumbnailSetAt || s.youtubeThumbnailError)
          ? { applied: Boolean(s.youtubeThumbnailSetAt), error: s.youtubeThumbnailError }
          : null,
      video:
        s.youtubeVideoId && !s.youtubeUploadUri
          ? postedVideo(s.youtubeVideoId, s.youtubeTitle ?? s.title, s)
          : null,
    },
    podcast: {
      feedUrl: feedUrl(deps.publicBaseUrl, church.slug),
      ownerEmailMissing: !(settings?.podcastOwnerEmail || deps.podcastOwnerEmail),
      job: await latest("podcast_publish"),
      episode:
        s.audioStorageKey && s.podcastPublishedAt
          ? {
              title: s.title,
              audioUrl: deps.storage.publicUrl(s.audioStorageKey),
              publishedAt: s.podcastPublishedAt.toISOString(),
              editRevision: s.podcastEditRevision ?? 0,
            }
          : null,
    },
  };
}

/** The newest Make clips job of one edit revision: the first Make clips, or the latest redo of it. */
async function latestMakeClipsJob(db: Db | DbTx, sermonId: string, revision: number) {
  const rows = await db
    .select()
    .from(processingJobs)
    .where(and(eq(processingJobs.sermonId, sermonId), eq(processingJobs.kind, "make_clips")))
    .orderBy(desc(processingJobs.createdAt));
  return rows.find((j) => (j.payload as unknown as MakeClipsPayload).editRevision === revision) ?? null;
}

/** The clips of one sermon as Redo clips judges them, with each clip's latest Post to YouTube job. */
export async function clipsForRedo(db: Db | DbTx, sermonId: string): Promise<ClipSummary[]> {
  const [rows, jobs] = await Promise.all([
    db.select().from(clips).where(eq(clips.sermonId, sermonId)),
    db
      .select()
      .from(processingJobs)
      .where(and(eq(processingJobs.sermonId, sermonId), eq(processingJobs.kind, "clip_youtube_upload")))
      .orderBy(asc(processingJobs.createdAt)),
  ]);
  const latest = new Map(jobs.map((j) => [String(j.payload.clipId), toJobSummary(j)]));
  return rows.map((c) => toClipSummary(c, latest.get(c.id) ?? null));
}

async function readySermon(db: Db, sermonId: string, editRevision: number): Promise<Sermon | Response> {
  const [s] = await db.select().from(sermons).where(eq(sermons.id, sermonId));
  if (!s) return error(404, "sermon not found");
  if (s.status !== "ready" || !s.masterStorageKey) return error(409, "Edit the sermon first.");
  if (s.editRevision !== editRevision) return error(409, "The sermon changed since this page loaded. Reload and try again.");
  return s;
}

/** `POST /api/sermons/:id/clips`: the Make clips click. Refuses plainly when there is no speech-to-text. */
export async function makeClipsRoute(deps: PublishingDeps, sermonId: string, req: Request): Promise<Response> {
  const { db } = deps;
  const input = await readJson(req, MakeClipsInput);
  if (!input.ok) return input.response;
  const s = await readySermon(db, sermonId, input.data.editRevision);
  if (s instanceof Response) return s;
  if (!(await deps.transcriber())) {
    return error(409, "Clips need speech-to-text for their captions, and none is set up on this computer.");
  }
  const payload: MakeClipsPayload = { editRevision: s.editRevision };
  const { job, created } = await enqueueOrRetry(db, {
    sermonId,
    kind: "make_clips",
    idempotencyKey: makeClipsJobKey(sermonId, s.editRevision),
    payload: { ...payload },
    maxAttempts: 2,
    steps: pendingSteps("make_clips"),
  });
  return json({ job: toJobSummary(job) }, { status: created ? 202 : 200 });
}

/**
 * `POST /api/sermons/:id/clips/redo`: the confirmed Redo clips, or Redo this one (`clipId`). Queues a make_clips
 * job for the next clip round of the current edit; the job makes the new clips first and swaps them in at the end,
 * so nothing changes until it lands and a failed redo leaves the old clips. Posted, scheduled and hand-edited clips
 * are kept (`clipKeep`); Redo this one replaces just the one clip, edited or not, but never a posted or scheduled one.
 */
export async function redoClipsRoute(deps: PublishingDeps, sermonId: string, req: Request): Promise<Response> {
  const { db } = deps;
  const input = await readJson(req, RedoClipsInput);
  if (!input.ok) return input.response;
  const s = await readySermon(db, sermonId, input.data.editRevision);
  if (s instanceof Response) return s;
  if (!(await deps.transcriber())) {
    return error(409, "Clips need speech-to-text for their captions, and none is set up on this computer.");
  }
  const current = (await clipsForRedo(db, sermonId)).filter((c) => c.editRevision === s.editRevision);
  if (!current.length) return error(409, "This edit has no clips yet. Make clips first.");
  const one = input.data.clipId ? current.find((c) => c.id === input.data.clipId) : undefined;
  if (input.data.clipId) {
    if (!one) return error(404, "That clip is gone. Reload the page.");
    if (!replaceable(one, true)) return error(409, "This clip is posted or scheduled on YouTube, so Studio leaves it as it is.");
  }
  // A tab from before a redo landed would count the wrong clips: it reloads first.
  if (input.data.round !== s.clipRound) return error(409, "The clips changed since this page loaded. Reload and try again.");
  const round = s.clipRound + 1;
  const payload: MakeClipsPayload = { editRevision: s.editRevision, redo: { round, ...(one ? { clipId: one.id } : {}) } };
  const { job, created } = await enqueueOrRetry(db, {
    sermonId,
    kind: "make_clips",
    idempotencyKey: redoClipsJobKey(sermonId, s.editRevision, round),
    payload: { ...payload },
    maxAttempts: 2,
    steps: pendingSteps("make_clips"),
  });
  return json({ job: toJobSummary(job) }, { status: created ? 202 : 200 });
}

/**
 * `POST /api/sermons/:id/youtube/copy`: the Write with AI click on the publish page. Queues the youtube_copy job for
 * this edit (the same job an edit queues on its own), or runs a failed one again. Only the suggestion changes: the
 * pastor's typed title and description stay in the form.
 */
export async function writeYouTubeCopyRoute(db: Db, sermonId: string, req: Request): Promise<Response> {
  const input = await readJson(req, WriteYouTubeCopyInput);
  if (!input.ok) return input.response;
  const s = await readySermon(db, sermonId, input.data.editRevision);
  if (s instanceof Response) return s;
  const { job, created } = await requestYouTubeCopy(db, sermonId, s.editRevision);
  return json({ job: toJobSummary(job) }, { status: created ? 202 : 200 });
}

/** `DELETE /api/clips/:id`: remove a clip the pastor doesn't want, and its file. A render in flight discards itself. */
export async function deleteClip(db: Db, storage: MediaStorage, clipId: string): Promise<Response> {
  const [gone] = await db.delete(clips).where(eq(clips.id, clipId)).returning();
  if (!gone) return new Response(null, { status: 204 }); // already removed: same outcome
  if (gone.storageKey) await storage.remove(gone.storageKey);
  return new Response(null, { status: 204 });
}

/**
 * `PUT /api/clips/:id/captions` (spec criterion 8): new caption text, same timings, then a re-render. Guarded
 * by `captionRevision`, so a double click or a stale tab gets the render already started.
 */
export async function editCaptions(db: Db, clipId: string, req: Request): Promise<Response> {
  const input = await readJson(req, EditCaptionsInput);
  if (!input.ok) return input.response;
  const out = await db.transaction(async (tx) => {
    const [c] = await tx.select().from(clips).where(eq(clips.id, clipId)).for("update");
    if (!c) return error(404, "clip not found");
    if (c.captionRevision !== input.data.captionRevision) return json(toClipSummary(c));
    if (input.data.texts.length !== c.captions.length) return error(422, `expected ${c.captions.length} caption lines, got ${input.data.texts.length}`);
    const [s] = await tx.select({ editRevision: sermons.editRevision }).from(sermons).where(eq(sermons.id, c.sermonId));
    if (s?.editRevision !== c.editRevision) return error(409, "This clip was cut from an earlier edit of the sermon. Make clips again to fix its captions.");
    // Exact, case included: "bryan" to "Bryan" is a change. Text is stored as typed. `captionsCased` is left as it
    // is: an old clip still uncased (no transcript to recase from) keeps drawing its text as stored.
    const captions = c.captions.map((l, i) => ({ ...l, text: displayText(input.data.texts[i]!) }));
    if (captions.every((l, i) => l.text === c.captions[i]!.text)) return json(toClipSummary(c));
    const [next] = await tx
      .update(clips)
      .set({ captions, captionsBeforeRecase: null, captionRevision: c.captionRevision + 1, status: "pending", lastError: null, handEditedAt: new Date() })
      .where(eq(clips.id, c.id))
      .returning();
    await enqueueReel(tx, next!);
    return json(toClipSummary(next!), { status: 202 });
  });
  return out;
}

/**
 * `PUT /api/clips/:id/window`: the Save in the trim editor. A new start and end, captions rebuilt from the
 * transcript for the new range, then one re-render (same framing, so it matches the live preview). Guarded by
 * `captionRevision`: a double click or a stale tab gets the render already started.
 */
export async function trimClip(db: Db, storage: MediaStorage, clipId: string, req: Request): Promise<Response> {
  const input = await readJson(req, TrimClipInput);
  if (!input.ok) return input.response;
  return db.transaction(async (tx) => {
    const [c] = await tx.select().from(clips).where(eq(clips.id, clipId)).for("update");
    if (!c) return error(404, "clip not found");
    if (c.captionRevision !== input.data.captionRevision) return json(toClipSummary(c));
    const [s] = await tx.select().from(sermons).where(eq(sermons.id, c.sermonId));
    if (!s || s.editRevision !== c.editRevision || s.durationSeconds == null) {
      return error(409, "This clip was cut from an earlier edit of the sermon. Make clips again to change it.");
    }
    const window = { startSeconds: input.data.startSeconds, endSeconds: input.data.endSeconds };
    const problem = checkWindow(window, trimBounds(s.durationSeconds, s.editReport?.openingClipSeconds ?? null, s.editReport?.closingClipSeconds ?? null));
    if (problem) return error(422, problem);
    if (Math.abs(window.startSeconds - c.startSeconds) < 0.001 && Math.abs(window.endSeconds - c.endSeconds) < 0.001) return json(toClipSummary(c));
    const key = wordsKey(s.churchId, s.id, c.editRevision);
    if (!(await storage.exists(key))) return error(409, "The transcript for this edit is gone. Make clips again.");
    const { words } = (await storage.file(key).json()) as { words: Word[] };
    const [next] = await tx
      .update(clips)
      .set({
        ...window,
        captions: captionLines(words, window.startSeconds, window.endSeconds),
        captionsCased: true,
        captionsBeforeRecase: null,
        captionRevision: c.captionRevision + 1,
        status: "pending",
        lastError: null,
        handEditedAt: new Date(),
      })
      .where(eq(clips.id, c.id))
      .returning();
    await enqueueReel(tx, next!);
    return json(toClipSummary(next!), { status: 202 });
  });
}

async function sermonAtRevision(db: Db, sermonId: string, url: URL): Promise<Sermon | Response> {
  const [s] = await db.select().from(sermons).where(eq(sermons.id, sermonId));
  if (!s) return error(404, "sermon not found");
  const revision = Number(url.searchParams.get("revision") ?? s.editRevision);
  if (!Number.isInteger(revision) || revision < 1) return error(400, "revision must be a positive integer");
  return { ...s, editRevision: revision };
}

/** `GET /api/sermons/:id/transcript?revision=N`: the words Make clips found, for the trim editor. */
export async function transcriptRoute(db: Db, storage: MediaStorage, sermonId: string, url: URL): Promise<Response> {
  const s = await sermonAtRevision(db, sermonId, url);
  if (s instanceof Response) return s;
  const key = wordsKey(s.churchId, s.id, s.editRevision);
  if (!(await storage.exists(key))) return error(404, "No transcript for this edit yet. Make clips first.");
  const cached = (await storage.file(key).json()) as { transcriber: string; words: Word[] };
  return json({ revision: s.editRevision, transcriber: cached.transcriber, words: cached.words }, { headers: { "cache-control": "private, max-age=3600" } });
}

export const WAVEFORM_PEAKS_PER_SECOND = 50;
const WAVEFORM_SAMPLE_RATE = 4000;

/** Peak level (0–255) per 1/`peaksPerSecond` s of mono 16-bit samples. */
export function waveformPeaks(samples: Int16Array, sampleRate: number, peaksPerSecond: number): Uint8Array {
  const per = Math.max(1, Math.round(sampleRate / peaksPerSecond));
  const out = new Uint8Array(Math.ceil(samples.length / per));
  for (let i = 0; i < out.length; i++) {
    let peak = 0;
    const end = Math.min(samples.length, (i + 1) * per);
    for (let j = i * per; j < end; j++) peak = Math.max(peak, Math.abs(samples[j]!));
    out[i] = Math.min(255, Math.round((peak / 32768) * 255));
  }
  return out;
}

/**
 * `GET /api/sermons/:id/waveform?revision=N`: the master's loudness for the trim timeline. Decoded once per
 * edit revision (a few seconds for a 45 minute sermon) and cached next to the master.
 */
export async function waveformRoute(db: Db, storage: MediaStorage, sermonId: string, url: URL): Promise<Response> {
  const s = await sermonAtRevision(db, sermonId, url);
  if (s instanceof Response) return s;
  const master = `master-r${s.editRevision}.mp4`;
  const masterKey = sermonKey(s.churchId, s.id, master);
  if (!(await storage.exists(masterKey))) return error(404, "No edited sermon for this revision.");
  const key = sermonKey(s.churchId, s.id, `work/peaks-r${s.editRevision}-${WAVEFORM_PEAKS_PER_SECOND}.bin`);
  if (!(await storage.exists(key))) {
    const pcmKey = sermonKey(s.churchId, s.id, `work/peaks-r${s.editRevision}-${crypto.randomUUID()}.pcm`);
    const pcm = await storage.prepareWrite(pcmKey);
    try {
      await run("ffmpeg", ["-y", "-i", storage.pathFor(masterKey), "-map", "0:a:0", "-vn", "-ac", "1", "-ar", String(WAVEFORM_SAMPLE_RATE), "-f", "s16le", "-c:a", "pcm_s16le", pcm]);
      const bytes = await Bun.file(pcm).arrayBuffer();
      await storage.write(key, waveformPeaks(new Int16Array(bytes, 0, bytes.byteLength >> 1), WAVEFORM_SAMPLE_RATE, WAVEFORM_PEAKS_PER_SECOND));
    } finally {
      await storage.remove(pcmKey);
    }
  }
  const peaks = new Uint8Array(await storage.file(key).arrayBuffer());
  return json(
    { revision: s.editRevision, peaksPerSecond: WAVEFORM_PEAKS_PER_SECOND, peaks: Buffer.from(peaks).toString("base64") },
    { headers: { "cache-control": "private, max-age=3600" } },
  );
}

/**
 * `PUT /api/clips/:id/post`: save the clip's title and social caption as the pastor edited them. Nothing is posted
 * anywhere. A new title re-renders the clip when its style shows the title on screen (a clip of the current edit).
 */
export async function editClipPost(db: Db, clipId: string, req: Request): Promise<Response> {
  const input = await readJson(req, EditClipPostInput);
  if (!input.ok) return input.response;
  const post = { title: input.data.title, socialCaption: input.data.socialCaption || null };
  return db.transaction(async (tx) => {
    const [before] = await tx.select().from(clips).where(eq(clips.id, clipId)).for("update");
    if (!before) return error(404, "clip not found");
    const [s] = await tx.select({ editRevision: sermons.editRevision, churchId: sermons.churchId }).from(sermons).where(eq(sermons.id, before.sermonId));
    const rerender = before.title !== post.title && s?.editRevision === before.editRevision && (await clipShowsTitle(tx, { ...before, title: post.title }, s.churchId));
    const [c] = await tx
      .update(clips)
      .set({
        ...post,
        handEditedAt: sql`CASE WHEN ${clips.title} IS DISTINCT FROM ${post.title} OR ${clips.socialCaption} IS DISTINCT FROM ${post.socialCaption} THEN now() ELSE ${clips.handEditedAt} END`,
        ...(rerender ? { captionRevision: before.captionRevision + 1, status: "pending" as const, lastError: null } : {}),
      })
      .where(eq(clips.id, clipId))
      .returning();
    if (rerender) await enqueueReel(tx, c!);
    return json(toClipSummary(c!), { status: rerender ? 202 : 200 });
  });
}

// ── YouTube ──

/**
 * Studio can't see which channel a connection posts to until its first post (upload scope only), so the first Public
 * or Unlisted post on it is confirmed once, naming the Google account. Without the answer: 409 with the line to ask.
 * With it: recorded on the connection, so it isn't asked again until someone connects again.
 */
async function confirmFirstPublicPost(
  db: Db,
  conn: typeof youtubeConnections.$inferSelect,
  post: { visibility: YouTubeVisibility; publishAt: string | null; confirmedPublic: boolean },
): Promise<Response | null> {
  const account = youtubeAccount(conn);
  if (!needsPublicPostConfirm(account, post)) return null;
  if (!post.confirmedPublic) return error(409, publicPostConfirmLine(account.email), { confirmPublicPost: true });
  await db.update(youtubeConnections).set({ publicPostConfirmedAt: new Date() }).where(eq(youtubeConnections.churchId, conn.churchId));
  return null;
}

/** `POST /api/sermons/:id/youtube`: the explicit Publish to YouTube click. Same edit twice → same upload. */
export async function publishYouTube(deps: PublishingDeps, sermonId: string, req: Request): Promise<Response> {
  if (!deps.youtube) return error(409, "YouTube is not set up on this computer.");
  const input = await readJson(req, PublishYouTubeInput);
  if (!input.ok) return input.response;
  const s = await readySermon(deps.db, sermonId, input.data.editRevision);
  if (s instanceof Response) return s;
  const [conn] = await deps.db.select().from(youtubeConnections).where(eq(youtubeConnections.churchId, s.churchId));
  if (!conn) return error(409, "Connect the church's YouTube channel first.");
  const late = scheduleProblem(input.data.publishAt);
  if (late) return late;
  const unconfirmed = await confirmFirstPublicPost(deps.db, conn, input.data);
  if (unconfirmed) return unconfirmed;
  const { title, description, visibility, publishAt } = input.data;
  const payload: YouTubeUploadPayload = { editRevision: s.editRevision, title, description, visibility, publishAt, thumbnailKey: s.youtubeThumbnailKey };
  const { job, created } = await enqueueOrRetry(deps.db, {
    sermonId,
    kind: "youtube_upload",
    idempotencyKey: youtubeJobKey(sermonId, s.editRevision),
    payload: { ...payload },
    steps: pendingSteps("youtube_upload"),
  });
  // A new post starts with no thumbnail outcome; the job records one.
  if (created) await deps.db.update(sermons).set({ youtubeThumbnailSetAt: null, youtubeThumbnailError: null }).where(eq(sermons.id, sermonId));
  return json({ job: toJobSummary(job) }, { status: created ? 202 : 200 });
}

/**
 * `POST /api/clips/:id/youtube`: the Post to YouTube click on a clip's Post tab. Saves the title and description as
 * the clip's post text, then queues the upload of this render. Same render twice → same upload.
 */
export async function postClipYouTube(deps: PublishingDeps, clipId: string, req: Request): Promise<Response> {
  if (!deps.youtube) return error(409, "YouTube is not set up on this computer.");
  const input = await readJson(req, PostClipYouTubeInput);
  if (!input.ok) return input.response;
  const { db } = deps;
  const [row] = await db.select({ clip: clips, churchId: sermons.churchId }).from(clips).innerJoin(sermons, eq(sermons.id, clips.sermonId)).where(eq(clips.id, clipId));
  if (!row) return error(404, "clip not found");
  const { clip } = row;
  if (clip.captionRevision !== input.data.captionRevision) return error(409, "The clip changed since this page loaded. Reload and try again.");
  if (clip.status !== "ready" || !clip.storageKey) return error(409, "Wait for the clip to finish rendering, then post it.");
  const [conn] = await db.select().from(youtubeConnections).where(eq(youtubeConnections.churchId, row.churchId));
  if (!conn) return error(409, "Connect the church's YouTube channel first.");
  const late = scheduleProblem(input.data.publishAt);
  if (late) return late;
  const unconfirmed = await confirmFirstPublicPost(db, conn, input.data);
  if (unconfirmed) return unconfirmed;
  const { title, description, visibility, publishAt } = input.data;
  const socialCaption = description.trim() || null;
  const changed = title !== clip.title || socialCaption !== clip.socialCaption;
  await db.update(clips).set({ title, socialCaption, ...(changed ? { handEditedAt: new Date() } : {}) }).where(eq(clips.id, clip.id));
  const payload: ClipYouTubeUploadPayload = { clipId: clip.id, captionRevision: clip.captionRevision, title, description, visibility, publishAt };
  const { job, created } = await enqueueOrRetry(db, {
    sermonId: clip.sermonId,
    kind: "clip_youtube_upload",
    idempotencyKey: clipYouTubeJobKey(clip.id, clip.captionRevision),
    payload: { ...payload },
    steps: pendingSteps("clip_youtube_upload"),
  });
  return json({ job: toJobSummary(job) }, { status: created ? 202 : 200 });
}
