import { databaseUrl } from "@studio/db";
import { resolve } from "node:path";

export const env = {
  port: Number(process.env.API_PORT ?? 3001),
  databaseUrl: databaseUrl(),
  mediaDir: resolve(process.env.MEDIA_DIR ?? "./.media"),
  /** The full API listens here only: it has no sign-in, so it must never be reachable from the internet. */
  host: process.env.API_HOST || "127.0.0.1",
  /** The public listener: podcast feed, episode MP3s and cover only. Point the tunnel here, never at `port`. */
  publicPort: Number(process.env.STUDIO_PUBLIC_PORT ?? 3002),
  publicHost: process.env.STUDIO_PUBLIC_HOST || "127.0.0.1",
  /** Where podcast apps reach the feed (enclosure and cover URLs). Must be public for Apple and Spotify. */
  publicBaseUrl: publicBaseUrl(),
  podcastOwnerEmail: process.env.STUDIO_PODCAST_OWNER_EMAIL || null,
  version: process.env.STUDIO_VERSION ?? "0.0.0-dev",
};
export type Env = typeof env;

/** `STUDIO_PUBLIC_BASE_URL`, or the pre-rename `PUBLIC_BASE_URL` an existing `.env` may still set. */
function publicBaseUrl(e: Record<string, string | undefined> = process.env): string {
  if (!e.STUDIO_PUBLIC_BASE_URL && e.PUBLIC_BASE_URL) {
    console.warn("PUBLIC_BASE_URL is now STUDIO_PUBLIC_BASE_URL; using PUBLIC_BASE_URL for now. Rename it in .env.");
  }
  const url = e.STUDIO_PUBLIC_BASE_URL || e.PUBLIC_BASE_URL || `http://localhost:${e.STUDIO_PUBLIC_PORT ?? 3002}`;
  return url.replace(/\/$/, "");
}
