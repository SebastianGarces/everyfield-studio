import { type Db, sermons } from "@studio/db";
import { THUMBNAIL_RULES, ThumbnailFrameInput } from "@studio/shared";
import { eq } from "drizzle-orm";
import { error, json, readJson } from "../http.ts";
import { applyThumbnail } from "../jobs/handlers/youtube-upload.ts";
import { run } from "../media/ffmpeg.ts";
import { type MediaStorage, sermonKey } from "../media/storage.ts";
import type { YouTubeApi } from "../youtube/google.ts";
import { mediaPath } from "./sermons.ts";

/**
 * The sermon's custom YouTube thumbnail: a frame picked from the edited sermon (rendered 1280×720 JPG) or an
 * uploaded JPG/PNG checked against YouTube's rules. It is sent with thumbnails.set after the video uploads.
 * (Clips get none: the API can't set a custom thumbnail on a Short.)
 */
export interface ThumbnailDeps {
  db: Db;
  storage: MediaStorage;
  youtube: YouTubeApi | null;
}

const MB2 = `${THUMBNAIL_RULES.maxBytes / 1024 / 1024} MB`;

async function sermonOr404(db: Db, sermonId: string) {
  const [s] = await db.select().from(sermons).where(eq(sermons.id, sermonId));
  return s ?? null;
}

/** Point the sermon at a new thumbnail file and remove the one it replaces. */
async function useThumbnail(deps: ThumbnailDeps, s: { id: string; youtubeThumbnailKey: string | null }, key: string | null, frameSeconds: number | null) {
  await deps.db.update(sermons).set({ youtubeThumbnailKey: key, youtubeThumbnailFrameSeconds: frameSeconds }).where(eq(sermons.id, s.id));
  if (s.youtubeThumbnailKey && s.youtubeThumbnailKey !== key) await deps.storage.remove(s.youtubeThumbnailKey);
  return json({ thumbnail: key ? { url: mediaPath(key), frameSeconds } : null });
}

/** `POST /api/sermons/:id/thumbnail/frame`: the edited sermon's frame at `atSeconds`, as a 1280×720 JPG under 2 MB. */
export async function thumbnailFromFrame(deps: ThumbnailDeps, sermonId: string, req: Request): Promise<Response> {
  const input = await readJson(req, ThumbnailFrameInput);
  if (!input.ok) return input.response;
  const s = await sermonOr404(deps.db, sermonId);
  if (!s) return error(404, "sermon not found");
  if (s.editRevision !== input.data.editRevision || !s.masterStorageKey) return error(409, "The sermon changed since this page loaded. Reload and try again.");
  const at = Math.min(input.data.atSeconds, Math.max(0, (s.durationSeconds ?? 0) - 0.1));
  const key = sermonKey(s.churchId, s.id, `thumbnail-${crypto.randomUUID()}.jpg`);
  const out = await deps.storage.prepareWrite(key);
  const { width, height } = THUMBNAIL_RULES;
  // Letterboxed, never stretched, if the master isn't 16:9. Quality 3 is ~150-400 KB at 1280×720; 8 is the fallback.
  for (const q of [3, 8]) {
    await run("ffmpeg", [
      "-y", "-ss", at.toFixed(3), "-i", deps.storage.pathFor(s.masterStorageKey), "-frames:v", "1",
      "-vf", `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1`,
      "-q:v", String(q), out,
    ]);
    if (Bun.file(out).size <= THUMBNAIL_RULES.maxBytes) break;
  }
  if (Bun.file(out).size > THUMBNAIL_RULES.maxBytes) {
    await deps.storage.remove(key);
    return error(422, `That frame makes a thumbnail over ${MB2}. Pick another frame.`);
  }
  return useThumbnail(deps, s, key, at);
}

/**
 * `PUT /api/sermons/:id/thumbnail`: an uploaded image as the request body. YouTube's rules: JPG or PNG, at most
 * 2 MB, 16:9, at least 640 px wide. Checked here so the pastor hears it now, not after the video is up.
 */
export async function uploadThumbnail(deps: ThumbnailDeps, sermonId: string, req: Request): Promise<Response> {
  const s = await sermonOr404(deps.db, sermonId);
  if (!s) return error(404, "sermon not found");
  const type = (req.headers.get("content-type") ?? "").split(";")[0]!.trim();
  const ext = type === "image/jpeg" ? "jpg" : type === "image/png" ? "png" : null;
  if (!ext) return error(415, "Use a JPG or PNG image.");
  const tooBig = () => error(413, `The image is over ${MB2}. YouTube takes thumbnails up to ${MB2}.`);
  if (Number(req.headers.get("content-length") ?? 0) > THUMBNAIL_RULES.maxBytes) return tooBig();
  // Read with a cap, so a body sent without a content-length is never held whole in memory.
  const bytes = await readCapped(req.body, THUMBNAIL_RULES.maxBytes);
  if (!bytes) return tooBig();
  if (bytes.byteLength === 0) return error(400, "The image is empty.");
  const key = sermonKey(s.churchId, s.id, `thumbnail-${crypto.randomUUID()}.${ext}`);
  await deps.storage.write(key, bytes);
  const problem = await imageProblem(deps.storage.pathFor(key), ext);
  if (problem) {
    await deps.storage.remove(key);
    return error(422, problem);
  }
  return useThumbnail(deps, s, key, null);
}

/** The whole body if it is at most `max` bytes; null (and the rest left unread) as soon as it goes over. */
export async function readCapped(body: ReadableStream<Uint8Array> | null, max: number): Promise<Uint8Array | null> {
  if (!body) return new Uint8Array(0);
  const parts: Uint8Array[] = [];
  let total = 0;
  const reader = body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    parts.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
}

/** Why an image can't be a YouTube thumbnail, or null. */
async function imageProblem(path: string, ext: "jpg" | "png"): Promise<string | null> {
  let width = 0;
  let height = 0;
  let codec = "";
  try {
    const out = JSON.parse((await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height,codec_name", "-of", "json", path])).stdout) as {
      streams?: { width?: number; height?: number; codec_name?: string }[];
    };
    ({ width = 0, height = 0, codec_name: codec = "" } = out.streams?.[0] ?? {});
  } catch {
    return "That file isn't an image Studio can read. Use a JPG or PNG.";
  }
  if (!width || !height || (ext === "jpg" ? !["mjpeg", "jpeg"].includes(codec) : codec !== "png")) return "That file isn't a JPG or PNG image.";
  if (Math.abs(width / height / THUMBNAIL_RULES.ratio - 1) > THUMBNAIL_RULES.ratioTolerance) {
    return `The image is ${width}×${height}. YouTube thumbnails are 16:9, like 1280×720.`;
  }
  if (width < THUMBNAIL_RULES.minWidth) return `The image is ${width}×${height}. YouTube needs at least ${THUMBNAIL_RULES.minWidth} px wide; 1280×720 is best.`;
  return null;
}

/** `DELETE /api/sermons/:id/thumbnail`: no custom thumbnail; YouTube picks one. */
export async function removeThumbnail(deps: ThumbnailDeps, sermonId: string): Promise<Response> {
  const s = await sermonOr404(deps.db, sermonId);
  if (!s) return error(404, "sermon not found");
  return useThumbnail(deps, s, null, null);
}

/**
 * `POST /api/sermons/:id/youtube/thumbnail`: Try again after YouTube refused the thumbnail (e.g. once the channel is
 * verified). Sends the chosen thumbnail to the posted video now; the video itself is not uploaded again.
 */
export async function retryThumbnail(deps: ThumbnailDeps, sermonId: string): Promise<Response> {
  if (!deps.youtube) return error(409, "YouTube is not set up on this computer.");
  const s = await sermonOr404(deps.db, sermonId);
  if (!s) return error(404, "sermon not found");
  if (!s.youtubeVideoId || s.youtubeUploadUri) return error(409, "Post the sermon to YouTube first.");
  if (!s.youtubeThumbnailKey) return error(409, "Pick a thumbnail first.");
  const result = await applyThumbnail({ db: deps.db, storage: deps.storage, signal: AbortSignal.timeout(60_000) }, deps.youtube, s.churchId, s.id, s.youtubeVideoId);
  return result ? json(result) : error(409, "Pick a thumbnail first.");
}
