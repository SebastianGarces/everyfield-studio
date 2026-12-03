import { bumpers, churchSettings, sermons } from "@studio/db";
import { eq, inArray } from "drizzle-orm";
import { autoEditArgs, probe, run } from "../../media/ffmpeg.ts";
import { sermonKey } from "../../media/storage.ts";
import { enqueueJob } from "../queue.ts";
import type { JobHandler } from "../types.ts";

/** Raw sermon + optional opening/closing bumpers → normalized master edit, then fan out publishing jobs. */
export const autoEdit: JobHandler = async (job, { db, storage, log }) => {
  const [sermon] = await db.select().from(sermons).where(eq(sermons.id, job.sermonId));
  if (!sermon) throw new Error(`sermon ${job.sermonId} not found`);
  if (!sermon.rawStorageKey) throw new Error("sermon has no raw upload");

  const bumperIds = [sermon.openingBumperId, sermon.closingBumperId].filter((id): id is string => Boolean(id));
  const rows = bumperIds.length ? await db.select().from(bumpers).where(inArray(bumpers.id, bumperIds)) : [];
  const keyOf = (id: string | null) => (id ? rows.find((b) => b.id === id)?.storageKey : undefined);
  const parts = [keyOf(sermon.openingBumperId), sermon.rawStorageKey, keyOf(sermon.closingBumperId)]
    .filter((k): k is string => Boolean(k))
    .map((k) => storage.pathFor(k));

  await db.update(sermons).set({ status: "processing" }).where(eq(sermons.id, sermon.id));
  const masterKey = sermonKey(sermon.churchId, sermon.id, "master.mp4");
  log("auto_edit: rendering master", { parts: parts.length });
  await run("ffmpeg", autoEditArgs(parts, await storage.prepareWrite(masterKey)));
  const probed = await probe(storage.pathFor(masterKey));

  await db
    .update(sermons)
    .set({ masterStorageKey: masterKey, durationSeconds: probed.durationSeconds, status: "ready" })
    .where(eq(sermons.id, sermon.id));

  await enqueueJob(db, { sermonId: sermon.id, kind: "podcast_publish", idempotencyKey: `podcast_publish:${sermon.id}` });
  const [settings] = await db.select().from(churchSettings).where(eq(churchSettings.churchId, sermon.churchId));
  if (settings?.youtubeChannelId) {
    await enqueueJob(db, { sermonId: sermon.id, kind: "youtube_upload", idempotencyKey: `youtube_upload:${sermon.id}` });
  }
  return { masterKey, durationSeconds: probed.durationSeconds, bumpers: rows.length };
};
