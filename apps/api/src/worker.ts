import { createDb } from "@studio/db";
import { hostname } from "node:os";
import { env } from "./env.ts";
import { handlers } from "./jobs/handlers/index.ts";
import { runWorker } from "./jobs/worker.ts";
import { createLocalStorage } from "./media/storage.ts";

const { db, close } = createDb(env.databaseUrl);
const storage = createLocalStorage(env.mediaDir, env.publicBaseUrl);
const controller = new AbortController();
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => controller.abort());

const workerId = `${hostname()}:${process.pid}`;
console.log(`studio worker ${workerId} polling (media: ${env.mediaDir})`);
await runWorker({ db, storage, handlers, workerId, signal: controller.signal });
await close();
