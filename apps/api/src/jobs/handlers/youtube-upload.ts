import { type Db, sermons, youtubeConnections } from "@studio/db";
import { eq } from "drizzle-orm";
import {
  GoogleError,
  refreshAccessToken,
  sendChunk,
  startUpload,
  UPLOAD_CHUNK_BYTES,
  uploadStatus,
  type UploadProgress,
  type YouTubeApi,
} from "../../youtube/google.ts";
import { NonRetryableError } from "../errors.ts";
import type { JobKindHandler } from "../types.ts";

export interface YouTubeUploadPayload {
  editRevision: number;
  title: string;
  description: string;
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
  const fresh = conn.accessTokenExpiresAt && conn.accessTokenExpiresAt.getTime() - Date.now() > REFRESH_MARGIN_MS;
  if (!opts.force && conn.accessToken && fresh) return conn.accessToken;
  const t = await refreshAccessToken(api, conn.refreshToken, opts.signal);
  await db
    .update(youtubeConnections)
    .set({ accessToken: t.accessToken, accessTokenExpiresAt: t.expiresAt, ...(t.refreshToken ? { refreshToken: t.refreshToken } : {}) })
    .where(eq(youtubeConnections.churchId, churchId));
  return t.accessToken;
}

const status = (err: unknown) => (err instanceof GoogleError ? err.status : undefined);

/** A Google answer that will be the same on every attempt fails the job now instead of after 3 tries. */
function failFast(err: unknown): never {
  if (err instanceof GoogleError && err.permanent) throw new NonRetryableError(err.message, { cause: err });
  throw err;
}

/**
 * Publish the edited sermon to the church's YouTube channel as a Private video (spec criterion 5), with a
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

const upload: JobKindHandler["run"] = async (job, { db, storage, step, youtube, signal }) => {
  const payload = job.payload as unknown as YouTubeUploadPayload;
  if (!youtube) throw new NonRetryableError("YouTube is not set up on this computer (YOUTUBE_CLIENT_ID and YOUTUBE_CLIENT_SECRET).");
  const [sermon] = await db.select().from(sermons).where(eq(sermons.id, job.sermonId));
  if (!sermon) throw new NonRetryableError(`sermon ${job.sermonId} not found`);
  if (sermon.youtubeVideoId && sermon.youtubeEditRevision === payload.editRevision && !sermon.youtubeUploadUri) {
    return { videoId: sermon.youtubeVideoId, reused: true };
  }
  if (sermon.editRevision !== payload.editRevision || !sermon.masterStorageKey || sermon.status !== "ready") {
    throw new NonRetryableError("The sermon was edited again after Publish was clicked. Publish again to send the new edit.");
  }

  await step("upload", "running", "Connecting");
  const file = storage.file(sermon.masterStorageKey);
  const size = file.size;
  const chunk = youtube.chunkBytes ?? UPLOAD_CHUNK_BYTES;
  let token = await accessToken(db, youtube, sermon.churchId, { signal });
  /** Run a Google call; on a 401 refresh the token once and run it again. */
  const authed = async <T>(call: (t: string) => Promise<T>): Promise<T> => {
    try {
      return await call(token);
    } catch (err) {
      if (status(err) !== 401) throw err;
      token = await accessToken(db, youtube, sermon.churchId, { force: true, signal });
      return call(token);
    }
  };

  let progress: UploadProgress | null = null;
  // A session left by an upload of an earlier edit is for a different file: start over.
  let session = sermon.youtubeEditRevision === payload.editRevision ? sermon.youtubeUploadUri : null;
  if (session) {
    const uri = session;
    progress = await authed((t) => uploadStatus(uri, t, size, signal));
    if ("gone" in progress) session = null;
  }
  if (!session) {
    session = await authed((t) => startUpload(youtube, t, { title: payload.title, description: payload.description }, size, signal));
    await db
      .update(sermons)
      .set({ youtubeUploadUri: session, youtubeEditRevision: payload.editRevision, youtubeTitle: payload.title })
      .where(eq(sermons.id, sermon.id));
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

  await db
    .update(sermons)
    .set({ youtubeVideoId: progress.videoId, youtubeEditRevision: payload.editRevision, youtubeTitle: payload.title, youtubeUploadUri: null })
    .where(eq(sermons.id, sermon.id));
  await step("upload", "done", "Private on YouTube");
  return { videoId: progress.videoId, bytes: size };
};
