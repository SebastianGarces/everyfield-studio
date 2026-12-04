import { churches, sermons } from "@studio/db";
import { eq } from "drizzle-orm";
import { podcastAudioArgs, probe, run } from "../../media/ffmpeg.ts";
import { sermonKey } from "../../media/storage.ts";
import { ensureCover } from "../../podcast/cover.ts";
import { NonRetryableError } from "../errors.ts";
import type { JobKindHandler } from "../types.ts";

export interface PodcastPublishPayload {
  editRevision: number;
}

/**
 * Publish to podcast (spec criterion 6): MP3 from the edited sermon, then the sermon is an episode in the
 * church's feed. Safe to run twice: the MP3 key is fixed per edit revision, and the first publish time is
 * kept, so the episode's guid and pubDate never move (podcast apps would show it twice otherwise).
 */
export const podcastPublish: JobKindHandler = {
  async run(job, { db, storage, step, signal }) {
    const payload = job.payload as unknown as PodcastPublishPayload;
    const [sermon] = await db.select().from(sermons).where(eq(sermons.id, job.sermonId));
    if (!sermon) throw new NonRetryableError(`sermon ${job.sermonId} not found`);
    if (sermon.editRevision !== payload.editRevision || !sermon.masterStorageKey || sermon.status !== "ready") {
      throw new NonRetryableError("The sermon was edited again after Publish was clicked. Publish again to send the new edit.");
    }
    const [church] = await db.select().from(churches).where(eq(churches.id, sermon.churchId));
    await step("extract_mp3", "running");
    await ensureCover(storage, church!, signal);
    const audioKey = sermonKey(sermon.churchId, sermon.id, `audio-r${payload.editRevision}.mp3`);
    await run("ffmpeg", podcastAudioArgs(storage.pathFor(sermon.masterStorageKey), await storage.prepareWrite(audioKey)), { signal });
    const audio = await probe(storage.pathFor(audioKey));
    if (!audio.hasAudio || audio.durationSeconds <= 0) throw new Error("the episode MP3 has no audio");
    const audioBytes = storage.file(audioKey).size;
    await db
      .update(sermons)
      .set({
        audioStorageKey: audioKey,
        audioBytes,
        audioDurationSeconds: audio.durationSeconds,
        podcastEditRevision: payload.editRevision,
        podcastPublishedAt: sermon.podcastPublishedAt ?? new Date(),
      })
      .where(eq(sermons.id, sermon.id));
    if (sermon.audioStorageKey && sermon.audioStorageKey !== audioKey) await storage.remove(sermon.audioStorageKey);
    await step("extract_mp3", "done", `${(audioBytes / 1e6).toFixed(1)} MB MP3`);
    return { audioKey, audioBytes, durationSeconds: audio.durationSeconds };
  },
};
