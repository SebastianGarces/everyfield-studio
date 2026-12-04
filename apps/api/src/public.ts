import type { Db } from "@studio/db";
import type { MediaStorage } from "./media/storage.ts";
import { type PodcastConfig, podcastPublic } from "./routes/podcast.ts";

/**
 * The only listener meant to face the internet (through a tunnel): the podcast feed, its episode MP3s and its
 * cover, for Apple Podcasts and Spotify. Everything else, `/api` and `/media` included, is 404 here; the full
 * API listens on localhost only. No CORS: podcast apps fetch server-side.
 */
export function createPublicApp(deps: { db: Db; storage: MediaStorage; podcast: PodcastConfig }): (req: Request) => Promise<Response> {
  return async (req) => {
    try {
      return await podcastPublic(deps.db, deps.storage, req, deps.podcast);
    } catch (err) {
      console.error(err);
      return new Response("internal error", { status: 500 });
    }
  };
}
