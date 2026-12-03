import type { Db } from "@studio/db";
import { sql } from "drizzle-orm";
import { error, UUID_RE } from "./http.ts";
import type { MediaStorage } from "./media/storage.ts";
import { type DbPing, health } from "./routes/health.ts";
import { podcastFeed } from "./routes/podcast.ts";
import { createClip, createSermon, listJobs, listSermons, uploadSermon } from "./routes/sermons.ts";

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
  "access-control-allow-methods": "GET,POST,OPTIONS",
  "access-control-allow-headers": "content-type",
};

/** A plain `Request → Response` handler so tests can call it without opening a port. */
export function createApp(deps: AppDeps): (req: Request) => Promise<Response> {
  const ping: DbPing = deps.ping ?? (async () => void (await deps.db.execute(sql`select 1`)));

  async function route(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const parts = url.pathname.split("/").filter(Boolean);
    const m = req.method;

    if (m === "OPTIONS") return new Response(null, { status: 204 });
    if (m === "GET" && url.pathname === "/health") return health(ping, deps.version);

    if (parts[0] === "api" && parts[1] === "sermons") {
      const id = parts[2];
      if (parts.length === 2 && m === "GET") return listSermons(deps.db, url);
      if (parts.length === 2 && m === "POST") return createSermon(deps.db, req);
      if (!id || !UUID_RE.test(id)) return error(404, "not found");
      if (parts.length === 4 && parts[3] === "upload" && m === "POST") return uploadSermon(deps.db, deps.storage, id, req, url);
      if (parts.length === 4 && parts[3] === "jobs" && m === "GET") return listJobs(deps.db, id);
      if (parts.length === 4 && parts[3] === "clips" && m === "POST") return createClip(deps.db, id, req);
    }

    if (m === "GET" && parts[0] === "podcast" && parts.length === 3 && parts[2] === "feed.xml") {
      return podcastFeed(deps.db, deps.storage, parts[1]!, deps.publicBaseUrl);
    }

    if (m === "GET" && parts[0] === "media" && parts.length > 1) {
      let key: string;
      try {
        key = parts.slice(1).map(decodeURIComponent).join("/");
        if (!(await deps.storage.exists(key))) return error(404, "not found");
      } catch {
        return error(400, "bad media path");
      }
      const name = key.split("/").at(-1)!;
      const headers: Record<string, string> = name.endsWith(".mp4") && key.includes("/reels/") ? { "content-disposition": `attachment; filename="${name}"` } : {};
      return new Response(deps.storage.file(key), { headers });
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
