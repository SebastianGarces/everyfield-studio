import type { Db } from "@studio/db";
import { sql } from "drizzle-orm";
import { error, UUID_RE } from "./http.ts";
import { serveFile } from "./media/serve.ts";
import type { MediaStorage } from "./media/storage.ts";
import { type DbPing, health } from "./routes/health.ts";
import { podcastFeed } from "./routes/podcast.ts";
import { createClip, createSermon, getSermon, listChurches, listJobs, listSermons, startEdit } from "./routes/sermons.ts";
import { putUpload } from "./routes/uploads.ts";

export interface AppDeps {
  db: Db;
  storage: MediaStorage;
  publicBaseUrl: string;
  version: string;
  /** Override for tests; defaults to `SELECT 1`. */
  ping?: DbPing;
}

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET,HEAD,POST,PUT,OPTIONS",
  "access-control-allow-headers": "content-type,range",
  "access-control-expose-headers": "content-range,accept-ranges,content-length",
};

/** A plain `Request → Response` handler so tests can call it without opening a port. */
export function createApp(deps: AppDeps): (req: Request) => Promise<Response> {
  const ping: DbPing = deps.ping ?? (async () => void (await deps.db.execute(sql`select 1`)));

  async function route(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const parts = url.pathname.split("/").filter(Boolean);
    const m = req.method;

    if (m === "OPTIONS") return new Response(null, { status: 204 });
    if (m === "GET" && (url.pathname === "/health" || url.pathname === "/api/health")) return health(ping, deps.version);

    if (parts[0] === "api" && parts[1] === "churches" && parts.length === 2 && m === "GET") return listChurches(deps.db);

    if (parts[0] === "api" && parts[1] === "uploads" && parts.length === 3 && m === "PUT") {
      if (!UUID_RE.test(parts[2]!)) return error(400, "upload id must be a uuid");
      return putUpload(deps.storage, parts[2]!.toLowerCase(), req, url);
    }

    if (parts[0] === "api" && parts[1] === "sermons") {
      const id = parts[2];
      if (parts.length === 2 && m === "GET") return listSermons(deps.db, url);
      if (parts.length === 2 && m === "POST") return createSermon(deps.db, deps.storage, req);
      if (!id || !UUID_RE.test(id)) return error(404, "not found");
      if (parts.length === 3 && m === "GET") return getSermon(deps.db, id);
      if (parts.length === 4 && parts[3] === "edit" && m === "POST") return startEdit(deps.db, id, req);
      if (parts.length === 4 && parts[3] === "jobs" && m === "GET") return listJobs(deps.db, id);
      if (parts.length === 4 && parts[3] === "clips" && m === "POST") return createClip(deps.db, id, req);
    }

    if (m === "GET" && parts[0] === "podcast" && parts.length === 3 && parts[2] === "feed.xml") {
      return podcastFeed(deps.db, deps.storage, parts[1]!, deps.publicBaseUrl);
    }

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
      const name = key.split("/").at(-1)!;
      const download: Record<string, string> = name.endsWith(".mp4") && key.includes("/reels/") ? { "content-disposition": `attachment; filename="${name}"` } : {};
      return serveFile(deps.storage.file(key), req, download);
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
