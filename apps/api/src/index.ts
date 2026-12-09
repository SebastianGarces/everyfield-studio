import { createDb } from "@studio/db";
import { caseLegacyCaptions } from "./clips/caption-look.ts";
import { env } from "./env.ts";
import { createLocalStorage } from "./media/storage.ts";
import { startServer } from "./server.ts";
import { startYouTube } from "./youtube/startup.ts";

/** API only. `bun run worker` runs the job worker; `src/all.ts` runs both in one process (dev, demo). */
const { db, close } = createDb(env.databaseUrl);
const storage = createLocalStorage(env.mediaDir, "");
console.log(`captions: recased ${await caseLegacyCaptions(db, storage)} older clips`);
const server = startServer(db, storage, await startYouTube(db));

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, async () => {
    await server.stop();
    await close();
    process.exit(0);
  });
}
