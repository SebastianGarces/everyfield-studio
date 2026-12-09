import { describeLocalAi } from "./ai/model.ts";
import { describeLocalAligner } from "./clips/aligner.ts";
import { warmCaptionBrowser } from "./clips/remotion-captions.ts";
import { describeLocalTranscriber } from "./edit/transcriber.ts";
import { createDb } from "@studio/db";
import { hostname } from "node:os";
import { join } from "node:path";
import { env } from "./env.ts";
import { handlers } from "./jobs/handlers/index.ts";
import { runWorker } from "./jobs/worker.ts";
import { killChildren, useChildRegistry } from "./media/children.ts";
import { createLocalStorage } from "./media/storage.ts";
import { startYouTube } from "./youtube/startup.ts";

const { db, close } = createDb(env.databaseUrl);
const storage = createLocalStorage(env.mediaDir, "");
await useChildRegistry(join(env.mediaDir, ".run", "children"));
const controller = new AbortController();
for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    controller.abort(); // kills the running job's ffmpeg and hands the job back to the queue
    killChildren();
  });
}

const workerId = `${hostname()}:${process.pid}`;
console.log(`studio worker ${workerId} polling (media: ${env.mediaDir})`);
console.log(await describeLocalTranscriber());
console.log(await describeLocalAligner());
console.log(await describeLocalAi());
warmCaptionBrowser();
await runWorker({ db, storage, handlers, workerId, youtube: await startYouTube(db), signal: controller.signal });
await close();
