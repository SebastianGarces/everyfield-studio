import type { UploadResult } from "@studio/shared";
import { error, json } from "../http.ts";
import { type ProbeResult, probe } from "../media/ffmpeg.ts";
import { type MediaStorage, uploadKey } from "../media/storage.ts";

export const VIDEO_EXTENSIONS = ["mp4", "mov", "m4v", "mkv", "webm"] as const;

function extensionOf(name: string | null): string | null {
  const ext = name?.split(".").at(-1)?.toLowerCase();
  return ext && (VIDEO_EXTENSIONS as readonly string[]).includes(ext) ? ext : null;
}

/**
 * `PUT /api/uploads/:uploadId?name=<file name>`: the request body is the file, streamed to disk.
 * The client picks the upload id, so a retried PUT replaces the same file instead of making a second one.
 */
export async function putUpload(storage: MediaStorage, uploadId: string, req: Request, url: URL): Promise<Response> {
  if (!req.body) return error(400, "The request body must be the video file.");
  const ext = extensionOf(url.searchParams.get("name"));
  if (!ext) return error(415, `Choose a video file (${VIDEO_EXTENSIONS.join(", ")}).`);
  const existing = await findUpload(storage, uploadId);
  if (existing && existing.key !== uploadKey(uploadId, ext)) await storage.remove(existing.key);

  const key = uploadKey(uploadId, ext);
  const { bytes } = await storage.write(key, req.body);
  if (bytes === 0) {
    await storage.remove(key);
    return error(400, "The file is empty.");
  }
  let probed: ProbeResult;
  try {
    probed = await probe(storage.pathFor(key));
  } catch {
    await storage.remove(key);
    return error(422, "This file isn't a video we can read.");
  }
  if (!probed.video) {
    await storage.remove(key);
    return error(422, "This file has no video track.");
  }
  const body: UploadResult = {
    uploadId,
    bytes,
    durationSeconds: probed.durationSeconds,
    hasAudio: probed.hasAudio,
    video: { width: probed.video.width, height: probed.video.height },
  };
  return json(body, { status: 201 });
}

/** The stored file for an upload id, whatever its extension. */
export async function findUpload(storage: MediaStorage, uploadId: string): Promise<{ key: string } | null> {
  for (const ext of VIDEO_EXTENSIONS) {
    const key = uploadKey(uploadId, ext);
    if (await storage.exists(key)) return { key };
  }
  return null;
}
