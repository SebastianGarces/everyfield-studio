import type { Db } from "@studio/db";
import { createApp } from "./app.ts";
import { env } from "./env.ts";
import { youtubeFromEnv } from "./youtube/google.ts";
import type { MediaStorage } from "./media/storage.ts";

/** Start the HTTP API. Sermon uploads are large: the body streams to disk, up to 20 GB per request. */
export function startServer(db: Db, storage: MediaStorage) {
  const fetch = createApp({
    db,
    storage,
    publicBaseUrl: env.publicBaseUrl,
    version: env.version,
    youtube: youtubeFromEnv(),
    podcastOwnerEmail: env.podcastOwnerEmail,
  });
  // idleTimeout 0: a multi-GB upload over a slow link, or a long Range stream, is never cut off mid-way.
  const server = Bun.serve({ port: env.port, fetch, maxRequestBodySize: 20 * 1024 ** 3, idleTimeout: 0 });
  console.log(`studio api listening on ${server.url}`);
  return server;
}
