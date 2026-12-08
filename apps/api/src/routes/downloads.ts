import { sermons } from "@studio/db";
import { downloadName } from "@studio/shared";
import { eq } from "drizzle-orm";
import type { AppDeps } from "../app.ts";
import { error } from "../http.ts";
import { podcastAudioArgs, run } from "../media/ffmpeg.ts";
import { serveFile } from "../media/serve.ts";
import { sermonKey } from "../media/storage.ts";

/** MP3s being made right now, by key: a second click waits for the first instead of encoding twice. */
const making = new Map<string, Promise<void>>();

/**
 * `GET /api/sermons/:id/audio.mp3`: the finished edit's audio as an MP3 to download, for uploading to Spotify for
 * Creators by hand. The same encoding as the podcast episode (`podcastAudioArgs`, 128k stereo) from the same master,
 * bumpers included; the master is already levelled to -16 LUFS when it is rendered, so nothing is levelled again.
 *
 * Only a download: the sermon is not marked as published to the podcast feed. When the episode MP3 of this edit
 * exists it is served as is; otherwise one is made once per edit revision (`download-audio-r<rev>.mp3`) and kept.
 */
export async function audioDownload({ db, storage }: AppDeps, sermonId: string, req: Request): Promise<Response> {
  const [s] = await db.select().from(sermons).where(eq(sermons.id, sermonId));
  if (!s) return error(404, "sermon not found");
  if (s.status !== "ready" || !s.masterStorageKey) return error(409, "The sermon isn't finished yet.");
  const name = downloadName(s.title, s.preachedOn, "mp3");
  const attachment = { "content-disposition": `attachment; filename="${name}"` };

  if (s.audioStorageKey && s.podcastEditRevision === s.editRevision && (await storage.exists(s.audioStorageKey))) {
    return serveFile(storage.file(s.audioStorageKey), req, attachment);
  }
  const key = sermonKey(s.churchId, s.id, `download-audio-r${s.editRevision}.mp3`);
  if (!(await storage.exists(key))) {
    let job = making.get(key);
    if (!job) {
      const master = storage.pathFor(s.masterStorageKey);
      job = (async () => {
        const part = sermonKey(s.churchId, s.id, `work/download-audio-r${s.editRevision}.part-${crypto.randomUUID()}.mp3`);
        try {
          await run("ffmpeg", podcastAudioArgs(master, await storage.prepareWrite(part)));
          await storage.move(part, key);
        } finally {
          await storage.remove(part);
        }
        // An earlier edit's download is never served again.
        for (let r = 1; r < s.editRevision; r++) await storage.remove(sermonKey(s.churchId, s.id, `download-audio-r${r}.mp3`));
      })().finally(() => making.delete(key));
      making.set(key, job);
    }
    try {
      await job;
    } catch (err) {
      console.error("audio download: could not make the MP3", { sermonId, error: err instanceof Error ? err.message : String(err) });
      return error(500, "Studio couldn't make the MP3. Try again.");
    }
  }
  return serveFile(storage.file(key), req, attachment);
}
