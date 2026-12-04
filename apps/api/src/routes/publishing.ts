import { churches, type Clip, clips, type Db, processingJobs, type Sermon, sermons, youtubeConnections, churchSettings } from "@studio/db";
import {
  type ClipSummary,
  EditCaptionsInput,
  MakeClipsInput,
  PublishYouTubeInput,
  type SermonPublishing,
} from "@studio/shared";
import { and, asc, desc, eq } from "drizzle-orm";
import { displayText } from "../clips/captions.ts";
import type { TranscriberSource } from "../edit/transcriber.ts";
import { error, json, readJson } from "../http.ts";
import { enqueueReel, type MakeClipsPayload } from "../jobs/handlers/make-clips.ts";
import type { YouTubeUploadPayload } from "../jobs/handlers/youtube-upload.ts";
import { enqueueOrRetry } from "../jobs/queue.ts";
import { pendingSteps } from "../jobs/steps.ts";
import type { MediaStorage } from "../media/storage.ts";
import { authorizeUrl, exchangeCode, myChannel, signState, verifyState, watchUrl, YOUTUBE_RECONNECT_MESSAGE, type YouTubeApi } from "../youtube/google.ts";
import { feedUrl, podcastJobKey } from "./podcast.ts";
import { mediaPath, toJobSummary } from "./sermons.ts";

export const makeClipsJobKey = (sermonId: string, revision: number) => `make_clips:${sermonId}:r${revision}`;
export const youtubeJobKey = (sermonId: string, revision: number) => `youtube_upload:${sermonId}:r${revision}`;

export interface PublishingDeps {
  db: Db;
  storage: MediaStorage;
  publicBaseUrl: string;
  youtube: YouTubeApi | null;
  transcriber: TranscriberSource;
  /** `STUDIO_PODCAST_OWNER_EMAIL`, used when the church settings have no owner email. */
  podcastOwnerEmail?: string | null;
}

export function toClipSummary(c: Clip): ClipSummary {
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
    captionRevision: c.captionRevision,
    url,
    lastError: c.lastError,
  };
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
  return {
    clips: { transcriber: transcriber?.name ?? null, job: rev ? await jobByKey(db, makeClipsJobKey(s.id, rev)) : null, clips: clipRows.map(toClipSummary) },
    youtube: {
      configured: deps.youtube != null,
      redirectUri: deps.youtube?.redirectUri ?? null,
      channel: conn ? { id: conn.channelId, title: conn.channelTitle } : null,
      job: ytJob,
      needsReconnect: ytJob?.status === "failed" && (ytJob.lastError ?? "").includes(YOUTUBE_RECONNECT_MESSAGE),
      video:
        s.youtubeVideoId && !s.youtubeUploadUri
          ? { id: s.youtubeVideoId, url: watchUrl(s.youtubeVideoId), title: s.youtubeTitle ?? s.title, privacy: "private" }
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
    const captions = c.captions.map((l, i) => ({ ...l, text: displayText(input.data.texts[i]!) }));
    if (captions.every((l, i) => l.text === c.captions[i]!.text)) return json(toClipSummary(c));
    const [next] = await tx
      .update(clips)
      .set({ captions, captionRevision: c.captionRevision + 1, status: "pending", lastError: null })
      .where(eq(clips.id, c.id))
      .returning();
    await enqueueReel(tx, next!);
    return json(toClipSummary(next!), { status: 202 });
  });
  return out;
}

// ── YouTube ──

/** `GET /api/youtube/connect?churchId&returnTo`: send the browser to Google's consent screen. */
export async function youtubeConnect(deps: PublishingDeps, url: URL): Promise<Response> {
  if (!deps.youtube) return error(409, "YouTube is not set up on this computer.");
  const churchId = url.searchParams.get("churchId") ?? "";
  const [church] = await deps.db.select({ id: churches.id }).from(churches).where(eq(churches.id, churchId));
  if (!church) return error(404, "church not found");
  const returnTo = url.searchParams.get("returnTo") ?? "/";
  const state = await signState(deps.youtube, { churchId, returnTo: returnTo.startsWith("/") && !returnTo.startsWith("//") ? returnTo : "/", issuedAt: Date.now() });
  return Response.redirect(authorizeUrl(deps.youtube, state), 302);
}

const back = (returnTo: string, params: Record<string, string>) =>
  new Response(null, { status: 302, headers: { location: `${returnTo}${returnTo.includes("?") ? "&" : "?"}${new URLSearchParams(params)}` } });

/** `GET /api/youtube/callback?code&state`: save the channel's tokens, then go back to the page. */
export async function youtubeCallback(deps: PublishingDeps, url: URL): Promise<Response> {
  if (!deps.youtube) return error(409, "YouTube is not set up on this computer.");
  const state = await verifyState(deps.youtube, url.searchParams.get("state") ?? "");
  if (!state) return error(400, "This sign-in link expired or was changed. Click Connect YouTube again.");
  const denied = url.searchParams.get("error");
  if (denied) return back(state.returnTo, { youtube: denied === "access_denied" ? "denied" : "error" });
  const code = url.searchParams.get("code");
  if (!code) return error(400, "Google sent no authorization code.");
  try {
    const tokens = await exchangeCode(deps.youtube, code);
    if (!tokens.refreshToken) throw new Error("Google returned no refresh token");
    const channel = await myChannel(deps.youtube, tokens.accessToken);
    const values = {
      channelId: channel.id,
      channelTitle: channel.title,
      refreshToken: tokens.refreshToken,
      accessToken: tokens.accessToken,
      accessTokenExpiresAt: tokens.expiresAt,
      scope: tokens.scope,
    };
    await deps.db.insert(youtubeConnections).values({ churchId: state.churchId, ...values }).onConflictDoUpdate({ target: youtubeConnections.churchId, set: values });
    return back(state.returnTo, { youtube: "connected" });
  } catch (err) {
    console.error("youtube callback", err);
    return back(state.returnTo, { youtube: "error" });
  }
}

/** `POST /api/sermons/:id/youtube`: the explicit Publish to YouTube click. Same edit twice → same upload. */
export async function publishYouTube(deps: PublishingDeps, sermonId: string, req: Request): Promise<Response> {
  if (!deps.youtube) return error(409, "YouTube is not set up on this computer.");
  const input = await readJson(req, PublishYouTubeInput);
  if (!input.ok) return input.response;
  const s = await readySermon(deps.db, sermonId, input.data.editRevision);
  if (s instanceof Response) return s;
  const [conn] = await deps.db.select({ id: youtubeConnections.churchId }).from(youtubeConnections).where(eq(youtubeConnections.churchId, s.churchId));
  if (!conn) return error(409, "Connect the church's YouTube channel first.");
  const payload: YouTubeUploadPayload = { editRevision: s.editRevision, title: input.data.title, description: input.data.description };
  const { job, created } = await enqueueOrRetry(deps.db, {
    sermonId,
    kind: "youtube_upload",
    idempotencyKey: youtubeJobKey(sermonId, s.editRevision),
    payload: { ...payload },
    steps: pendingSteps("youtube_upload"),
  });
  return json({ job: toJobSummary(job) }, { status: created ? 202 : 200 });
}
