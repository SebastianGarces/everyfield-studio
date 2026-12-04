import { createDb } from "@studio/db";
import { hostname } from "node:os";
import { env } from "./env.ts";
import { handlers } from "./jobs/handlers/index.ts";
import { runWorker } from "./jobs/worker.ts";
import { createLocalStorage } from "./media/storage.ts";
import { startServer } from "./server.ts";

/**
 * API and job worker in one process, so `bun run dev` is all the demo needs. ffmpeg runs as child
 * processes, so a long render never blocks requests.
 */
const { db, close } = createDb(env.databaseUrl);
const storage = createLocalStorage(env.mediaDir, env.publicBaseUrl);
const server = startServer(db, storage);
const controller = new AbortController();
const workerId = `${hostname()}:${process.pid}`;
console.log(`studio worker ${workerId} polling (media: ${env.mediaDir})`);
const worker = runWorker({ db, storage, handlers, workerId, signal: controller.signal });

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, async () => {
    controller.abort();
    await server.stop();
    await Promise.race([worker, Bun.sleep(2000)]);
    await close();
    process.exit(0);
  });
}
