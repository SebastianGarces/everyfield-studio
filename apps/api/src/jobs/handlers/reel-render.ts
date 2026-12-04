import { clips, sermons } from "@studio/db";
import { REEL_ASPECT } from "@studio/shared";
import { eq } from "drizzle-orm";
import { probe, reelArgs, run } from "../../media/ffmpeg.ts";
import { sermonKey } from "../../media/storage.ts";
import type { JobKindHandler } from "../types.ts";

/** Render a downloadable 9:16 vertical reel for a clip range of the master edit. */
export const reelRender: JobKindHandler = { run: async (job, { db, storage }) => {
  if (!job.clipId) throw new Error("reel_render job has no clipId");
  const [clip] = await db.select().from(clips).where(eq(clips.id, job.clipId));
  if (!clip) throw new Error(`clip ${job.clipId} not found`);
  const [sermon] = await db.select().from(sermons).where(eq(sermons.id, clip.sermonId));
  if (!sermon?.masterStorageKey) throw new Error("sermon has no master edit yet");

  await db.update(clips).set({ status: "rendering" }).where(eq(clips.id, clip.id));
  const key = sermonKey(sermon.churchId, sermon.id, `reels/${clip.id}.mp4`);
  await run("ffmpeg", reelArgs(storage.pathFor(sermon.masterStorageKey), await storage.prepareWrite(key), clip.startSeconds, clip.endSeconds));
  const probed = await probe(storage.pathFor(key));
  if (probed.video?.width !== REEL_ASPECT.width || probed.video?.height !== REEL_ASPECT.height) {
    throw new Error(`reel rendered at ${probed.video?.width}x${probed.video?.height}, expected 1080x1920`);
  }
  await db.update(clips).set({ status: "ready", storageKey: key }).where(eq(clips.id, clip.id));
  return { key, durationSeconds: probed.durationSeconds };
} };
