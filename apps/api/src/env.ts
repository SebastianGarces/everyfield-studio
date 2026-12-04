import { databaseUrl } from "@studio/db";
import { resolve } from "node:path";

export const env = {
  port: Number(process.env.API_PORT ?? 3001),
  databaseUrl: databaseUrl(),
  mediaDir: resolve(process.env.MEDIA_DIR ?? "./.media"),
  /** Where podcast apps reach the feed and the MP3s (enclosure URLs). Must be public for Apple and Spotify. */
  publicBaseUrl: (process.env.STUDIO_PUBLIC_BASE_URL || `http://localhost:${process.env.API_PORT ?? 3001}`).replace(/\/$/, ""),
  podcastOwnerEmail: process.env.STUDIO_PODCAST_OWNER_EMAIL || null,
  version: process.env.STUDIO_VERSION ?? "0.0.0-dev",
};
export type Env = typeof env;
