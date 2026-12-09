import type { Db } from "@studio/db";
import { sql } from "drizzle-orm";
import { error, UUID_RE } from "./http.ts";
import { serveFile } from "./media/serve.ts";
import type { MediaStorage } from "./media/storage.ts";
import { type DbPing, health } from "./routes/health.ts";
import { podcastPublic, publishPodcast } from "./routes/podcast.ts";
import { removeThumbnail, retryThumbnail, thumbnailFromFrame, uploadThumbnail } from "./routes/thumbnail.ts";
import { disconnectYouTube, getConnections, youtubeCallback, youtubeConnect } from "./routes/connections.ts";
import { deleteClip, editCaptions, editClipPost, makeClipsRoute, postClipYouTube, redoClipsRoute, publishYouTube, transcriptRoute, trimClip, waveformRoute, writeYouTubeCopyRoute } from "./routes/publishing.ts";
import { createSermon, getSermon, listChurches, listJobs, listSermons, startEdit } from "./routes/sermons.ts";
import { localTranscriber, type TranscriberSource } from "./edit/transcriber.ts";
import type { YouTubeApi } from "./youtube/google.ts";
import { youtubeWatch } from "./youtube/watch.ts";
import { aiUsageRoute } from "./routes/ai-usage.ts";
import { deleteChurch, deleteSermon, getChurch } from "./routes/delete.ts";
import { audioDownload } from "./routes/downloads.ts";
import { sharePackDownload } from "./routes/share-pack.ts";
import { captionPreview, getBranding, plainClip, removeLogo, saveBranding, saveClipLook, saveSpeaker, uploadLogo } from "./routes/caption-style.ts";
import { joinUploads, orderUploads, putUpload } from "./routes/uploads.ts";

export interface AppDeps {
  db: Db;
  storage: MediaStorage;
  publicBaseUrl: string;
  version: string;
  /** YouTube app credentials and endpoints; null shows the "not set up" state. */
  youtube: YouTubeApi | null;
  /** itunes:owner email for the podcast feed when the church has none. */
  podcastOwnerEmail?: string | null;
  /** Defaults to the local whisper.cpp (or none). */
  transcriber?: TranscriberSource;
  /** Override for tests; defaults to `SELECT 1`. */
  ping?: DbPing;
}

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET,HEAD,POST,PUT,DELETE,OPTIONS",
  "access-control-allow-headers": "content-type,range",
  "access-control-expose-headers": "content-range,accept-ranges,content-length",
};

/** A plain `Request → Response` handler so tests can call it without opening a port. */
export function createApp(input: AppDeps): (req: Request) => Promise<Response> {
  const deps = { ...input, transcriber: input.transcriber ?? (() => localTranscriber()) };
  const ping: DbPing = deps.ping ?? (async () => void (await deps.db.execute(sql`select 1`)));
  const watch = youtubeWatch(deps.db, deps.youtube);

  async function route(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const parts = url.pathname.split("/").filter(Boolean);
    const m = req.method;

    if (m === "OPTIONS") return new Response(null, { status: 204 });
    if (m === "GET" && (url.pathname === "/health" || url.pathname === "/api/health")) return health(ping, deps.version);

    // Any use of the app notices a YouTube connection Google stopped accepting (issue #17). The pages that show the
    // connection wait for the check, briefly; the rest don't.
    const showsConnection = m === "GET" && ((parts[1] === "churches" && parts[3] === "connections") || (parts[1] === "sermons" && parts.length === 3));
    if (parts[0] === "api" && m === "GET") {
      if (showsConnection) await watch.checkBriefly();
      else void watch.check();
    }

    if (parts[0] === "api" && parts[1] === "churches" && parts.length === 2 && m === "GET") return listChurches(deps.db);
    if (parts[0] === "api" && parts[1] === "churches" && parts.length === 3 && parts[2] && UUID_RE.test(parts[2])) {
      if (m === "GET") return getChurch(deps.db, parts[2]);
      if (m === "DELETE") return deleteChurch(deps, parts[2], req);
    }
    if (parts[0] === "api" && parts[1] === "churches" && parts.length === 4 && parts[2] && UUID_RE.test(parts[2])) {
      if (parts[3] === "connections" && m === "GET") return getConnections(deps, parts[2]);
      if (parts[3] === "youtube" && m === "DELETE") return disconnectYouTube(deps, parts[2]);
      if (parts[3] === "branding" && m === "GET") return getBranding(deps.db, parts[2]);
      if (parts[3] === "branding" && m === "PUT") return saveBranding(deps.db, parts[2], req);
    }
    if (parts[0] === "api" && parts[1] === "churches" && parts.length === 5 && parts[2] && UUID_RE.test(parts[2]) && parts[3] === "branding" && parts[4] === "logo") {
      if (m === "PUT") return uploadLogo(deps, parts[2], req);
      if (m === "DELETE") return removeLogo(deps, parts[2]);
    }
    if (parts[0] === "api" && parts[1] === "ai-usage" && parts.length === 2 && m === "GET") return aiUsageRoute(deps.db, url);

    if (parts[0] === "api" && parts[1] === "uploads" && parts.length === 3 && m === "POST") {
      if (parts[2] === "order") return orderUploads(deps.storage, req);
      if (parts[2] === "join") return joinUploads(deps.storage, req);
    }
    if (parts[0] === "api" && parts[1] === "uploads" && parts.length === 3 && m === "PUT") {
      if (!UUID_RE.test(parts[2]!)) return error(400, "upload id must be a uuid");
      return putUpload(deps.storage, parts[2]!.toLowerCase(), req, url);
    }

    if (parts[0] === "api" && parts[1] === "sermons") {
      const id = parts[2];
      if (parts.length === 2 && m === "GET") return listSermons(deps.db, url);
      if (parts.length === 2 && m === "POST") return createSermon(deps.db, deps.storage, req);
      if (!id || !UUID_RE.test(id)) return error(404, "not found");
      if (parts.length === 3 && m === "GET") return getSermon(deps, id);
      if (parts.length === 3 && m === "DELETE") return deleteSermon(deps, id);
      if (parts.length === 4 && parts[3] === "edit" && m === "POST") return startEdit(deps.db, id, req);
      if (parts.length === 4 && parts[3] === "jobs" && m === "GET") return listJobs(deps.db, id);
      if (parts.length === 4 && parts[3] === "audio.mp3" && (m === "GET" || m === "HEAD")) return audioDownload(deps, id, req);
      if (parts.length === 4 && parts[3] === "share-pack.zip" && m === "GET") return sharePackDownload(deps, id);
      if (parts.length === 4 && parts[3] === "clips" && m === "POST") return makeClipsRoute(deps, id, req);
      if (parts.length === 5 && parts[3] === "clips" && parts[4] === "redo" && m === "POST") return redoClipsRoute(deps, id, req);
      if (parts.length === 4 && parts[3] === "transcript" && m === "GET") return transcriptRoute(deps.db, deps.storage, id, url);
      if (parts.length === 4 && parts[3] === "waveform" && m === "GET") return waveformRoute(deps.db, deps.storage, id, url);
      if (parts.length === 4 && parts[3] === "youtube" && m === "POST") return publishYouTube(deps, id, req);
      if (parts.length === 5 && parts[3] === "youtube" && parts[4] === "thumbnail" && m === "POST") return retryThumbnail(deps, id);
      if (parts.length === 5 && parts[3] === "youtube" && parts[4] === "copy" && m === "POST") return writeYouTubeCopyRoute(deps.db, id, req);
      if (parts.length === 5 && parts[3] === "thumbnail" && parts[4] === "frame" && m === "POST") return thumbnailFromFrame(deps, id, req);
      if (parts.length === 4 && parts[3] === "thumbnail" && m === "PUT") return uploadThumbnail(deps, id, req);
      if (parts.length === 4 && parts[3] === "thumbnail" && m === "DELETE") return removeThumbnail(deps, id);
      if (parts.length === 4 && parts[3] === "podcast" && m === "POST") return publishPodcast(deps.db, id, req);
      if (parts.length === 4 && parts[3] === "speaker" && m === "PUT") return saveSpeaker(deps.db, id, req);
    }

    if (parts[0] === "api" && parts[1] === "clips" && parts[2] && UUID_RE.test(parts[2])) {
      if (parts.length === 3 && m === "DELETE") return deleteClip(deps.db, deps.storage, parts[2]);
      if (parts.length === 4 && parts[3] === "captions" && m === "PUT") return editCaptions(deps.db, parts[2], req);
      if (parts.length === 4 && parts[3] === "window" && m === "PUT") return trimClip(deps.db, deps.storage, parts[2], req);
      if (parts.length === 4 && parts[3] === "post" && m === "PUT") return editClipPost(deps.db, parts[2], req);
      if (parts.length === 4 && parts[3] === "youtube" && m === "POST") return postClipYouTube(deps, parts[2], req);
      if (parts.length === 4 && parts[3] === "look" && m === "PUT") return saveClipLook(deps.db, parts[2], req);
      if (parts.length === 4 && parts[3] === "caption-preview" && m === "GET") return captionPreview(deps, parts[2]);
      if (parts.length === 4 && parts[3] === "plain.mp4" && (m === "GET" || m === "HEAD")) return plainClip(deps, parts[2], req);
    }

    if (parts[0] === "api" && parts[1] === "youtube" && parts.length === 3 && m === "GET") {
      if (parts[2] === "connect") return youtubeConnect(deps, url);
      if (parts[2] === "callback") return youtubeCallback(deps, url);
    }

    // The same podcast routes as the public listener, so the page's feed and episode links work locally too.
    if (parts[0] === "podcast") return podcastPublic(deps.db, deps.storage, req, { publicBaseUrl: deps.publicBaseUrl, ownerEmail: deps.podcastOwnerEmail });

    if ((m === "GET" || m === "HEAD") && parts[0] === "media" && parts.length > 1) {
      let key: string;
      try {
        key = parts.slice(1).map(decodeURIComponent).join("/");
        // Dot folders hold process bookkeeping (e.g. `.run/children`), never media.
        if (key.split("/").some((p) => p.startsWith("."))) return error(404, "not found");
        if (!(await deps.storage.exists(key))) return error(404, "not found");
      } catch {
        return error(400, "bad media path");
      }
      // `?download=name.mp4` serves the same file as an attachment (the clip Download button).
      const asked = url.searchParams.get("download");
      const name = asked && /^[\w.-]{1,120}$/.test(asked) ? asked : null;
      return serveFile(deps.storage.file(key), req, name ? { "content-disposition": `attachment; filename="${name}"` } : {});
    }

    return error(404, "not found");
  }

  return async (req) => {
    let res: Response;
    try {
      res = await route(req);
    } catch (err) {
      console.error(err);
      res = error(500, "internal error");
    }
    for (const [k, v] of Object.entries(CORS)) res.headers.set(k, v);
    return res;
  };
}
