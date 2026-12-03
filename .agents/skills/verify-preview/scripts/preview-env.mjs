import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";

const LOCAL_HOSTS = ["localhost", "127.0.0.1", "::1", "[::1]"];

export function composeEnv(mainFile, worktreeFile) {
  const read = (f) => (existsSync(f) ? parseEnv(readFileSync(f, "utf8")) : {});
  return { ...read(mainFile), ...read(worktreeFile) };
}

const list = (value) => (value ?? "").split(",").map((s) => s.trim()).filter(Boolean);

// Previews run against a local, throwaway Postgres only. Extra hosts (for example a Docker network alias)
// can be allowed with STUDIO_DEV_DB_HOSTS=host1,host2.
export function assertDevelopmentDatabase(env, extraHosts = list(process.env.STUDIO_DEV_DB_HOSTS)) {
  let host = "";
  try { host = new URL(env.DATABASE_URL).hostname; } catch { }
  if (!host || ![...LOCAL_HOSTS, ...extraHosts].includes(host))
    throw new Error("Refused: the composed preview env DATABASE_URL is not a local development Postgres (value not shown).");
}

// Env names whose value must be the preview's own URL (an auth origin, a public base URL).
// Portless replaces ${PREVIEW_URL}. Default: none; set STUDIO_PREVIEW_ORIGIN_VARS=NAME1,NAME2.
export function composePreviewEnv(env, fixed, configEnv = {}, originVars = list(process.env.STUDIO_PREVIEW_ORIGIN_VARS)) {
  const origins = Object.fromEntries(originVars.map((name) => [name, "${PREVIEW_URL}"]));
  return { ...env, ...origins, ...fixed, ...configEnv };
}
