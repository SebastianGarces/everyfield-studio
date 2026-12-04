import { churches, type Clip, clips, type Db, processingJobs, type Sermon, sermons, youtubeConnections, churchSettings } from "@studio/db";
import {
  captionLines,
  checkWindow,
  type ClipSummary,
  EditCaptionsInput,
  EditClipPostInput,
  MakeClipsInput,
  PublishYouTubeInput,
  type SermonPublishing,
  TrimClipInput,
  trimBounds,
  type Word,
} from "@studio/shared";
import { and, asc, desc, eq } from "drizzle-orm";
import { displayText } from "../clips/captions.ts";
import type { TranscriberSource } from "../edit/transcriber.ts";
import { error, json, readJson } from "../http.ts";
import { enqueueReel, type MakeClipsPayload, wordsKey } from "../jobs/handlers/make-clips.ts";
import type { YouTubeUploadPayload } from "../jobs/handlers/youtube-upload.ts";
import { enqueueOrRetry } from "../jobs/queue.ts";
import { pendingSteps } from "../jobs/steps.ts";
import { run } from "../media/ffmpeg.ts";
import { type MediaStorage, sermonKey } from "../media/storage.ts";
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
    socialCaption: c.socialCaption,
    captionRevision: c.captionRevision,
    url,
    lastError: c.lastError,
    framing: c.framing,
    cropX: c.cropX,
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
      suggestion:
        s.youtubeSuggestion && s.youtubeSuggestion.editRevision === rev
          ? { title: s.youtubeSuggestion.title, description: s.youtubeSuggestion.description, by: s.youtubeSuggestion.by }
          : null,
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
        captionRevision: c.captionRevision + 1,
        status: "pending",
        lastError: null,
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
 * `PUT /api/clips/:id/post`: save the clip's title and social caption as the pastor edited them. Text only:
 * nothing re-renders and nothing is posted anywhere.
 */
export async function editClipPost(db: Db, clipId: string, req: Request): Promise<Response> {
  const input = await readJson(req, EditClipPostInput);
  if (!input.ok) return input.response;
  const [c] = await db
    .update(clips)
    .set({ title: input.data.title, socialCaption: input.data.socialCaption || null })
    .where(eq(clips.id, clipId))
    .returning();
  return c ? json(toClipSummary(c)) : error(404, "clip not found");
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
