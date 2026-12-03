import { createDb } from "@studio/db";
import { createApp } from "./app.ts";
import { env } from "./env.ts";
import { createLocalStorage } from "./media/storage.ts";

const { db, close } = createDb(env.databaseUrl);
const storage = createLocalStorage(env.mediaDir, env.publicBaseUrl);
const fetch = createApp({ db, storage, publicBaseUrl: env.publicBaseUrl, version: env.version });

// Sermon uploads are large; allow up to 10 GB per request.
const server = Bun.serve({ port: env.port, fetch, maxRequestBodySize: 10 * 1024 ** 3 });
console.log(`studio api listening on ${server.url}`);

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, async () => {
    await server.stop();
    await close();
    process.exit(0);
  });
}
