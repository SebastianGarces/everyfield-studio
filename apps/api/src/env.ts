import { databaseUrl } from "@studio/db";
import { resolve } from "node:path";

export const env = {
  port: Number(process.env.API_PORT ?? 3001),
  databaseUrl: databaseUrl(),
  mediaDir: resolve(process.env.MEDIA_DIR ?? "./.media"),
  publicBaseUrl: (process.env.PUBLIC_BASE_URL ?? `http://localhost:${process.env.API_PORT ?? 3001}`).replace(/\/$/, ""),
  version: process.env.STUDIO_VERSION ?? "0.0.0-dev",
};
export type Env = typeof env;
