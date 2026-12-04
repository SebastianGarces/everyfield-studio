import { sermons } from "@studio/db";
import { eq } from "drizzle-orm";
import { podcastAudioArgs, run } from "../../media/ffmpeg.ts";
import { sermonKey } from "../../media/storage.ts";
import type { JobKindHandler } from "../types.ts";

/** Extract MP3 audio from the master edit. The RSS feed route lists every sermon with audio. */
export const podcastPublish: JobKindHandler = { run: async (job, { db, storage }) => {
  const [sermon] = await db.select().from(sermons).where(eq(sermons.id, job.sermonId));
  if (!sermon?.masterStorageKey) throw new Error("sermon has no master edit yet");
  const audioKey = sermonKey(sermon.churchId, sermon.id, "audio.mp3");
  await run("ffmpeg", podcastAudioArgs(storage.pathFor(sermon.masterStorageKey), await storage.prepareWrite(audioKey)));
  const audioBytes = storage.file(audioKey).size;
  await db
    .update(sermons)
    // Keep the first publish time on retry so the feed item's pubDate never moves.
    .set({ audioStorageKey: audioKey, audioBytes, podcastPublishedAt: sermon.podcastPublishedAt ?? new Date() })
    .where(eq(sermons.id, sermon.id));
  return { audioKey, audioBytes };
} };
