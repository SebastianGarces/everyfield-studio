import { type Db, sermons, youtubeConnections } from "@studio/db";
import { eq } from "drizzle-orm";
import { refreshAccessToken, sendBytes, startUpload, uploadStatus, type UploadProgress, type YouTubeApi } from "../../youtube/google.ts";
import type { JobKindHandler } from "../types.ts";

export interface YouTubeUploadPayload {
  editRevision: number;
  title: string;
  description: string;
}

/** A valid access token for the church's channel, refreshed (and saved) when it is about to expire. */
async function accessToken(db: Db, api: YouTubeApi, churchId: string): Promise<string> {
  const [conn] = await db.select().from(youtubeConnections).where(eq(youtubeConnections.churchId, churchId));
  if (!conn) throw new Error("YouTube is not connected for this church. Click Connect YouTube, then publish again.");
  if (conn.accessToken && conn.accessTokenExpiresAt && conn.accessTokenExpiresAt.getTime() - Date.now() > 60_000) return conn.accessToken;
  const t = await refreshAccessToken(api, conn.refreshToken);
  await db
    .update(youtubeConnections)
    .set({ accessToken: t.accessToken, accessTokenExpiresAt: t.expiresAt, ...(t.refreshToken ? { refreshToken: t.refreshToken } : {}) })
    .where(eq(youtubeConnections.churchId, churchId));
  return t.accessToken;
}

/**
 * Publish the edited sermon to the church's YouTube channel as a Private video (spec criterion 5), with a
 * resumable upload.
 *
 * Safe to run twice: the upload session URI is saved on the sermon before any bytes go out. A retry asks that
 * session how far it got and resumes, or picks up the finished video's id, so a crash never makes a second
 * video. Once the video id is saved for this edit revision, a rerun returns it without calling YouTube.
 */
export const youtubeUpload: JobKindHandler = {
  async run(job, { db, storage, step, youtube }) {
    const payload = job.payload as unknown as YouTubeUploadPayload;
    if (!youtube) throw new Error("YouTube is not set up on this computer (YOUTUBE_CLIENT_ID and YOUTUBE_CLIENT_SECRET).");
    const [sermon] = await db.select().from(sermons).where(eq(sermons.id, job.sermonId));
    if (!sermon) throw new Error(`sermon ${job.sermonId} not found`);
    if (sermon.youtubeVideoId && sermon.youtubeEditRevision === payload.editRevision && !sermon.youtubeUploadUri) {
      return { videoId: sermon.youtubeVideoId, reused: true };
    }
    if (sermon.editRevision !== payload.editRevision || !sermon.masterStorageKey || sermon.status !== "ready") {
      throw new Error("The sermon was edited again after Publish was clicked. Publish again to send the new edit.");
    }

    await step("upload", "running", "Connecting");
    const file = storage.file(sermon.masterStorageKey);
    const size = file.size;
    let token = await accessToken(db, youtube, sermon.churchId);

    let progress: UploadProgress | null = null;
    // A session left by an upload of an earlier edit is for a different file: start over.
    let session = sermon.youtubeEditRevision === payload.editRevision ? sermon.youtubeUploadUri : null;
    if (session) {
      progress = await uploadStatus(session, token, size);
      if ("gone" in progress) session = null;
    }
    if (!session) {
      session = await startUpload(youtube, token, { title: payload.title, description: payload.description }, size);
      await db
        .update(sermons)
        .set({ youtubeUploadUri: session, youtubeEditRevision: payload.editRevision, youtubeTitle: payload.title })
        .where(eq(sermons.id, sermon.id));
      progress = { done: false, nextByte: 0 };
    }

    // A few short resumes if the connection drops mid-file; past that the job fails and a retry resumes.
    for (let attempt = 0; progress && !("gone" in progress) && !progress.done && attempt < 5; attempt++) {
      await step("upload", "running", `Sending ${Math.round(size / 1e6)} MB${progress.nextByte ? ` from ${Math.round(progress.nextByte / 1e6)} MB` : ""}`);
      try {
        progress = await sendBytes(session, token, file, progress.nextByte);
      } catch (err) {
        if ((err as { status?: number }).status === 401) token = await accessToken(db, youtube, sermon.churchId);
        else if ((err as { status?: number }).status && (err as { status: number }).status < 500) throw err;
        progress = await uploadStatus(session, token, size);
      }
    }
    if (!progress || "gone" in progress) throw new Error("YouTube dropped the upload session; trying again starts a new one.");
    if (!progress.done) throw new Error("The upload did not finish; trying again resumes it.");

    await db
      .update(sermons)
      .set({ youtubeVideoId: progress.videoId, youtubeEditRevision: payload.editRevision, youtubeTitle: payload.title, youtubeUploadUri: null })
      .where(eq(sermons.id, sermon.id));
    await step("upload", "done", "Private on YouTube");
    return { videoId: progress.videoId, bytes: size };
  },
};
