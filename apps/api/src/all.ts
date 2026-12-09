import { createDb } from "@studio/db";
import { hostname } from "node:os";
import { join } from "node:path";
import { env } from "./env.ts";
import { describeLocalAi } from "./ai/model.ts";
import { describeLocalAligner } from "./clips/aligner.ts";
import { caseLegacyCaptions } from "./clips/caption-look.ts";
import { warmCaptionBrowser } from "./clips/remotion-captions.ts";
import { describeLocalTranscriber } from "./edit/transcriber.ts";
import { handlers } from "./jobs/handlers/index.ts";
import { runWorker } from "./jobs/worker.ts";
import { killChildren, useChildRegistry } from "./media/children.ts";
import { createLocalStorage } from "./media/storage.ts";
import { startYouTube } from "./youtube/startup.ts";
import { startServer } from "./server.ts";

/**
 * API and job worker in one process, so `bun run dev` is all the demo needs. ffmpeg runs as child
 * processes, so a long render never blocks requests.
 */
const { db, close } = createDb(env.databaseUrl);
// Media URLs are same-origin paths (`/media/...`): the web app proxies them to this local-only API.
const storage = createLocalStorage(env.mediaDir, "");
await useChildRegistry(join(env.mediaDir, ".run", "children"));
console.log(`captions: recased ${await caseLegacyCaptions(db, storage)} older clips`);
const youtube = await startYouTube(db);
const server = startServer(db, storage, youtube);
const controller = new AbortController();
const workerId = `${hostname()}:${process.pid}`;
console.log(`studio worker ${workerId} polling (media: ${env.mediaDir})`);
console.log(await describeLocalTranscriber());
console.log(await describeLocalAligner());
console.log(await describeLocalAi());
warmCaptionBrowser();
const worker = runWorker({ db, storage, handlers, workerId, youtube, signal: controller.signal });

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, async () => {
    controller.abort(); // kills the running job's ffmpeg and hands the job back to the queue
    killChildren();
    await server.stop();
    await Promise.race([worker, Bun.sleep(2000)]);
    await close();
    process.exit(0);
  });
}
