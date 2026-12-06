import { forgetRevokedConnection } from "../../youtube/connect-problem.ts";
import { clips, type Db, sermons, youtubeConnections } from "@studio/db";
import type { YouTubeVisibility } from "@studio/shared";
import { eq } from "drizzle-orm";
import {
  GoogleError,
  NO_CHANNEL,
  refreshAccessToken,
  sendChunk,
  startUpload,
  setThumbnail,
  thumbnailProblem,
  UPLOAD_CHUNK_BYTES,
  uploadStatus,
  type UploadedChannel,
  type UploadProgress,
  type VideoMetadata,
  YOUTUBE_RECONNECT_MESSAGE,
  type YouTubeApi,
} from "../../youtube/google.ts";
import { TokenVaultError } from "../../youtube/token-vault.ts";
import { NonRetryableError } from "../errors.ts";
import type { JobContext, JobKindHandler } from "../types.ts";

export interface YouTubeUploadPayload {
  editRevision: number;
  title: string;
  description: string;
  /** Absent on jobs queued before visibility existed: those were Private. */
  visibility?: YouTubeVisibility;
  publishAt?: string | null;
  /**
   * The custom thumbnail chosen when Post was clicked (sermon only), or null. Kept for the record: the job sends
   * the sermon's thumbnail as it is when the video is up, so a pick made after Post counts.
   */
  thumbnailKey?: string | null;
}

/** What the pastor chose, as Google gets it and as Studio keeps it on the sermon or clip. */
function chosen(p: { title: string; description: string; visibility?: YouTubeVisibility; publishAt?: string | null }) {
  const publishAt = p.publishAt ?? null;
  const visibility: YouTubeVisibility = publishAt ? "private" : (p.visibility ?? "private");
  return {
    meta: { title: p.title, description: p.description, visibility, publishAt },
    saved: { youtubeTitle: p.title, youtubeVisibility: visibility, youtubePublishAt: publishAt ? new Date(publishAt) : null },
  };
}

/** Refresh this long before the stored expiry: one chunk of a big upload can take minutes. */
const REFRESH_MARGIN_MS = 10 * 60_000;

/**
 * A valid access token for the church's channel, refreshed (and saved) when it is close to expiry, or always
 * with `force` (Google said 401 to the cached one).
 */
export async function accessToken(db: Db, api: YouTubeApi, churchId: string, opts: { force?: boolean; signal?: AbortSignal } = {}): Promise<string> {
  const [conn] = await db.select().from(youtubeConnections).where(eq(youtubeConnections.churchId, churchId));
  if (!conn) throw new NonRetryableError("YouTube is not connected for this church. Click Connect YouTube, then publish again.");
  const { vault } = api;
  const fresh = conn.accessTokenExpiresAt && conn.accessTokenExpiresAt.getTime() - Date.now() > REFRESH_MARGIN_MS;
  let refreshToken: string;
  let cached: string | null;
  try {
    refreshToken = vault.open(conn.refreshToken, churchId, "refresh_token");
    cached = conn.accessToken ? vault.open(conn.accessToken, churchId, "access_token") : null;
  } catch (err) {
    // The key file changed since this connection was saved: the tokens are unreadable, but kept, in case the
    // right key comes back. Connecting again replaces them.
    if (err instanceof TokenVaultError) throw new NonRetryableError(YOUTUBE_RECONNECT_MESSAGE, { cause: err });
    throw err;
  }
  if (!opts.force && cached && fresh) return cached;
  let t;
  try {
    t = await refreshAccessToken(api, refreshToken, opts.signal);
  } catch (err) {
    // Google no longer accepts the connection: access was removed in the Google account, or it expired. Delete what
    // we keep from Google now; the pages then say to reconnect.
    if (err instanceof GoogleError && err.reason === "invalid_grant") await forgetRevokedConnection(db, churchId);
    throw err;
  }
  await db
    .update(youtubeConnections)
    .set({
      accessToken: vault.seal(t.accessToken, churchId, "access_token"),
      accessTokenExpiresAt: t.expiresAt,
      ...(t.refreshToken ? { refreshToken: vault.seal(t.refreshToken, churchId, "refresh_token") } : {}),
    })
    .where(eq(youtubeConnections.churchId, churchId));
  return t.accessToken;
}

const status = (err: unknown) => (err instanceof GoogleError ? err.status : undefined);

/** A 401 a fresh token fixes. Not `youtubeSignupRequired`: that account has no channel, whatever the token. */
const staleToken = (err: unknown) => status(err) === 401 && !(err instanceof GoogleError && err.reason === NO_CHANNEL);

/**
 * Remember which channel the connection posts to, from the upload's own answer: connecting no longer reads it
 * (no youtube.readonly), so Connections names the channel from the first post on.
 */
async function rememberChannel(db: Db, churchId: string, channel: UploadedChannel | null): Promise<void> {
  if (!channel) return;
  await db.update(youtubeConnections).set({ channelId: channel.id, channelTitle: channel.title }).where(eq(youtubeConnections.churchId, churchId));
}

/** A Google answer that will be the same on every attempt fails the job now instead of after 3 tries. */
function failFast(err: unknown): never {
  if (err instanceof GoogleError && err.permanent) throw new NonRetryableError(err.message, { cause: err });
  throw err;
}

/**
 * Publish the edited sermon to the church's YouTube channel (Private, Unlisted, Public or scheduled), with a
 * resumable upload sent in chunks so the page shows progress and a dropped connection costs one chunk.
 *
 * Safe to run twice: the upload session URI is saved on the sermon before any bytes go out. A retry asks that
 * session how far it got and resumes, or picks up the finished video's id, so a crash never makes a second
 * video. Once the video id is saved for this edit revision, a rerun returns it without calling YouTube.
 */
export const youtubeUpload: JobKindHandler = {
  async run(job, ctx) {
    try {
      return await upload(job, ctx);
    } catch (err) {
      failFast(err);
    }
  },
};

const upload: JobKindHandler["run"] = async (job, ctx) => {
  const { db, storage, youtube } = ctx;
  const payload = job.payload as unknown as YouTubeUploadPayload;
  if (!youtube) throw new NonRetryableError(NOT_SET_UP);
  const [sermon] = await db.select().from(sermons).where(eq(sermons.id, job.sermonId));
  if (!sermon) throw new NonRetryableError(`sermon ${job.sermonId} not found`);
  if (sermon.youtubeVideoId && sermon.youtubeEditRevision === payload.editRevision && !sermon.youtubeUploadUri) {
    // A retry after a crash between the video and its thumbnail finishes the thumbnail, once.
    const pending = sermon.youtubeThumbnailKey && !sermon.youtubeThumbnailSetAt && !sermon.youtubeThumbnailError;
    const thumbnail = pending ? await applyThumbnail(ctx, youtube, sermon.churchId, sermon.id, sermon.youtubeVideoId) : null;
    return { videoId: sermon.youtubeVideoId, reused: true, thumbnail };
  }
  if (sermon.editRevision !== payload.editRevision || !sermon.masterStorageKey || sermon.status !== "ready") {
    throw new NonRetryableError("The sermon was edited again after Publish was clicked. Publish again to send the new edit.");
  }
  const file = storage.file(sermon.masterStorageKey);
  const { meta, saved } = chosen(payload);
  const { videoId, channel } = await resumableUpload(ctx, youtube, {
    churchId: sermon.churchId,
    file,
    meta,
    // A session left by an upload of an earlier edit is for a different file: start over.
    savedSession: sermon.youtubeEditRevision === payload.editRevision ? sermon.youtubeUploadUri : null,
    saveSession: async (uri) => {
      await db.update(sermons).set({ youtubeUploadUri: uri, youtubeEditRevision: payload.editRevision, ...saved }).where(eq(sermons.id, sermon.id));
    },
  });
  await db
    .update(sermons)
    .set({ youtubeVideoId: videoId, youtubeEditRevision: payload.editRevision, ...saved, ...postedTo(channel), youtubeUploadUri: null })
    .where(eq(sermons.id, sermon.id));
  await ctx.step("upload", "done", doneDetail(meta));
  // The thumbnail as it is now, not as it was at the click: the pastor may have picked another frame, uploaded an
  // image or removed it while the video went up, and the file it replaced is deleted.
  const thumbnail = await applyThumbnail(ctx, youtube, sermon.churchId, sermon.id, videoId);
  return { videoId, bytes: file.size, thumbnail };
};

const NOT_SET_UP = "YouTube is not set up on this computer (YOUTUBE_CLIENT_ID and YOUTUBE_CLIENT_SECRET).";

/**
 * Set the sermon video's custom thumbnail, the one the sermon has now, and record the outcome on the sermon; with
 * none chosen, YouTube picks one and null is returned. Never throws for a Google refusal:
 * the video is already published, so a thumbnail YouTube won't take (an unverified channel, most often) is a note
 * with its reason, not a failed post. A worker shutdown still aborts it.
 */
export async function applyThumbnail(
  ctx: Pick<JobContext, "db" | "storage" | "signal"> & { step?: JobContext["step"] },
  youtube: YouTubeApi,
  churchId: string,
  sermonId: string,
  videoId: string,
): Promise<{ applied: boolean; error: string | null } | null> {
  const { db, storage, signal } = ctx;
  const current = async () => (await db.select({ key: sermons.youtubeThumbnailKey }).from(sermons).where(eq(sermons.id, sermonId)))[0]?.key ?? null;
  let key = await current();
  if (!key) {
    await ctx.step?.("thumbnail", "skipped", "YouTube picks one");
    return null;
  }
  await ctx.step?.("thumbnail", "running", null);
  let error: string | null = null;
  try {
    let file = storage.file(key);
    if (!(await file.exists())) {
      // Replaced between the read and now: the new pick's file is the one to send.
      key = (await current()) ?? key;
      file = storage.file(key);
    }
    if (!(await file.exists())) throw new Error("thumbnail file is gone");
    const contentType = key.endsWith(".png") ? "image/png" : "image/jpeg";
    try {
      await setThumbnail(youtube, await accessToken(db, youtube, churchId, { signal }), videoId, file, contentType, signal);
    } catch (err) {
      if (!staleToken(err)) throw err;
      await setThumbnail(youtube, await accessToken(db, youtube, churchId, { force: true, signal }), videoId, file, contentType, signal);
    }
  } catch (err) {
    if (signal.aborted) throw err;
    error = err instanceof Error && err.message === "thumbnail file is gone" ? "The chosen thumbnail is gone. Pick it again, then try again." : thumbnailProblem(err);
    console.error("thumbnails.set", err);
  }
  await db
    .update(sermons)
    .set(error ? { youtubeThumbnailError: error, youtubeThumbnailSetAt: null } : { youtubeThumbnailError: null, youtubeThumbnailSetAt: new Date() })
    .where(eq(sermons.id, sermonId));
  await ctx.step?.("thumbnail", error ? "skipped" : "done", error ? "Not applied" : "Custom thumbnail set");
  return { applied: !error, error };
}

export interface ClipYouTubeUploadPayload extends Omit<YouTubeUploadPayload, "editRevision" | "thumbnailKey"> {
  clipId: string;
  /** The render being posted: a caption fix or a trim after the click makes a new render, which is not this one. */
  captionRevision: number;
}

const doneDetail = (m: VideoMetadata) =>
  m.publishAt ? "Scheduled on YouTube" : `${m.visibility === "public" ? "Public" : m.visibility === "unlisted" ? "Unlisted" : "Private"} on YouTube`;

/**
 * Post one rendered clip to the church's channel. Same resumable upload and the same
 * idempotency rules as the sermon: the session is saved on the clip first, and a finished post is never sent twice.
 */
export const clipYouTubeUpload: JobKindHandler = {
  async run(job, ctx) {
    try {
      return await uploadClip(job, ctx);
    } catch (err) {
      failFast(err);
    }
  },
};

const uploadClip: JobKindHandler["run"] = async (job, ctx) => {
  const { db, storage, youtube } = ctx;
  const payload = job.payload as unknown as ClipYouTubeUploadPayload;
  if (!youtube) throw new NonRetryableError(NOT_SET_UP);
  const [row] = await db.select({ clip: clips, churchId: sermons.churchId }).from(clips).innerJoin(sermons, eq(sermons.id, clips.sermonId)).where(eq(clips.id, payload.clipId));
  if (!row) throw new NonRetryableError("This clip was removed before it was posted.");
  const { clip, churchId } = row;
  if (clip.youtubeVideoId && clip.youtubeCaptionRevision === payload.captionRevision && !clip.youtubeUploadUri) {
    return { videoId: clip.youtubeVideoId, reused: true };
  }
  if (clip.captionRevision !== payload.captionRevision || clip.status !== "ready" || !clip.storageKey) {
    throw new NonRetryableError("The clip changed after Post to YouTube was clicked. Post again to send the new version.");
  }
  const file = storage.file(clip.storageKey);
  const { meta, saved } = chosen(payload);
  const { videoId, channel } = await resumableUpload(ctx, youtube, {
    churchId,
    file,
    meta,
    savedSession: clip.youtubeCaptionRevision === payload.captionRevision ? clip.youtubeUploadUri : null,
    saveSession: async (uri) => {
      await db.update(clips).set({ youtubeUploadUri: uri, youtubeCaptionRevision: payload.captionRevision, ...saved }).where(eq(clips.id, clip.id));
    },
  });
  await db
    .update(clips)
    .set({ youtubeVideoId: videoId, youtubeCaptionRevision: payload.captionRevision, ...saved, ...postedTo(channel), youtubeUploadUri: null })
    .where(eq(clips.id, clip.id));
  await ctx.step("upload", "done", doneDetail(meta));
  return { videoId, bytes: file.size };
};

interface UploadTarget {
  churchId: string;
  file: Blob;
  meta: VideoMetadata;
  /** The session saved by an earlier attempt at this same file, if any. */
  savedSession: string | null;
  /** Save a new session before any bytes go out, so a crash resumes it instead of making a second video. */
  saveSession: (uri: string) => Promise<void>;
}

/** Upload `file`, then remember the channel it went to. Returns the new video's id and that channel. */
async function resumableUpload(ctx: JobContext, youtube: YouTubeApi, target: UploadTarget): Promise<{ videoId: string; channel: UploadedChannel | null }> {
  const done = await sendResumable(ctx, youtube, target);
  await rememberChannel(ctx.db, target.churchId, done.channel);
  return done;
}

/** The channel a video went to, kept on the sermon or clip so the page names it as soon as the upload is done. */
const postedTo = (channel: UploadedChannel | null) => (channel ? { youtubeChannelId: channel.id, youtubeChannelTitle: channel.title } : {});

/**
 * Upload `file` with a resumable session sent in chunks, so the page shows progress and a dropped connection costs
 * one chunk. Resumes `savedSession` when Google still has it.
 */
async function sendResumable({ db, step, signal }: JobContext, youtube: YouTubeApi, target: UploadTarget): Promise<{ videoId: string; channel: UploadedChannel | null }> {
  await step("upload", "running", "Connecting");
  const { file, churchId } = target;
  const size = file.size;
  const chunk = youtube.chunkBytes ?? UPLOAD_CHUNK_BYTES;
  let token = await accessToken(db, youtube, churchId, { signal });
  /** Run a Google call; on a 401 refresh the token once and run it again. */
  const authed = async <T>(call: (t: string) => Promise<T>): Promise<T> => {
    try {
      return await call(token);
    } catch (err) {
      if (!staleToken(err)) throw err;
      token = await accessToken(db, youtube, churchId, { force: true, signal });
      return call(token);
    }
  };

  let progress: UploadProgress | null = null;
  let session = target.savedSession;
  if (session) {
    const uri = session;
    progress = await authed((t) => uploadStatus(uri, t, size, signal));
    if ("gone" in progress) session = null;
  }
  if (!session) {
    session = await authed((t) => startUpload(youtube, t, target.meta, size, signal));
    await target.saveSession(session);
    progress = { done: false, nextByte: 0 };
  }
  const uri = session;

  // Chunk by chunk. A dropped chunk is retried from what Google kept, a few times in a row; past that the job
  // fails and a retry resumes from the saved session.
  let drops = 0;
  while (progress && !("gone" in progress) && !progress.done) {
    const from = progress.nextByte;
    await step("upload", "running", `${Math.floor((from / size) * 100)}% of ${Math.round(size / 1e6)} MB`);
    try {
      progress = await authed((t) => sendChunk(uri, t, file, from, chunk, signal));
    } catch (err) {
      if (signal.aborted || (err instanceof GoogleError && err.permanent)) throw err;
      if (++drops > 5) throw err;
      progress = await authed((t) => uploadStatus(uri, t, size, signal));
      continue;
    }
    if (!("gone" in progress) && !progress.done && progress.nextByte <= from) {
      if (++drops > 5) throw new Error("YouTube keeps not taking the next part of the upload; trying again resumes it.");
    } else drops = 0;
  }
  if (!progress || "gone" in progress) throw new Error("YouTube dropped the upload session; trying again starts a new one.");
  if (!progress.done) throw new Error("The upload did not finish; trying again resumes it.");
  return { videoId: progress.videoId, channel: progress.channel };
}
