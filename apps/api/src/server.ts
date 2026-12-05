import type { Db } from "@studio/db";
import { createApp } from "./app.ts";
import { createPublicApp } from "./public.ts";
import { env } from "./env.ts";
import type { YouTubeApi } from "./youtube/google.ts";
import type { MediaStorage } from "./media/storage.ts";

/** Start the HTTP API. Sermon uploads are large: the body streams to disk, up to 20 GB per request. */
export function startServer(db: Db, storage: MediaStorage, youtube: YouTubeApi | null) {
  const fetch = createApp({
    db,
    storage,
    publicBaseUrl: env.publicBaseUrl,
    version: env.version,
    youtube,
    podcastOwnerEmail: env.podcastOwnerEmail,
  });
  // idleTimeout 0: a multi-GB upload over a slow link, or a long Range stream, is never cut off mid-way.
  const server = Bun.serve({ hostname: env.host, port: env.port, fetch, maxRequestBodySize: 20 * 1024 ** 3, idleTimeout: 0 });
  console.log(`studio api listening on ${server.url} (local only)`);
  const publicServer = Bun.serve({
    hostname: env.publicHost,
    port: env.publicPort,
    fetch: createPublicApp({ db, storage, podcast: { publicBaseUrl: env.publicBaseUrl, ownerEmail: env.podcastOwnerEmail } }),
    maxRequestBodySize: 1024,
    idleTimeout: 0,
  });
  console.log(`studio podcast feed listening on ${publicServer.url} (public as ${env.publicBaseUrl})`);
  return {
    stop: async () => {
      await Promise.all([server.stop(), publicServer.stop()]);
    },
  };
}
