import { JoinPartsInput, type JoinResult, OrderPartsInput, type PartsOrder, type UploadResult } from "@studio/shared";
import { error, json, readJson } from "../http.ts";
import { rm } from "node:fs/promises";
import { findOverlap, orderParts } from "../ingest/order.ts";
import { compareSeams, partFacts, SEAM_AUDIO_RATE, sampleSeams } from "../ingest/seams.ts";
import {
  type JoinPart,
  joinCopyArgs,
  joinListFile,
  joinReencodeArgs,
  type ProbeResult,
  probe,
  renderTarget,
  run,
} from "../media/ffmpeg.ts";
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

/** Run `fn` over `items`, at most `limit` at a time (each seam sample runs four ffmpeg processes). */
async function mapLimited<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const k = next++;
        out[k] = await fn(items[k]!);
      }
    }),
  );
  return out;
}

type Found = { uploadId: string; key: string; probed: ProbeResult };

async function findAll(storage: MediaStorage, uploadIds: string[]): Promise<Found[] | Response> {
  if (new Set(uploadIds).size !== uploadIds.length) return error(422, "The same file is listed twice.");
  const found: Found[] = [];
  for (const uploadId of uploadIds) {
    const f = await findUpload(storage, uploadId);
    if (!f) return error(404, "A file hasn't finished uploading.");
    found.push({ uploadId, key: f.key, probed: await probe(storage.pathFor(f.key)) });
  }
  return found;
}

/**
 * `POST /api/uploads/order`: put a recording's uploaded files in order, with how sure Studio is of each place
 * and why. Reads only: the upload page then joins the files in this order (`POST /api/uploads/join`), without asking.
 */
export async function orderUploads(storage: MediaStorage, req: Request): Promise<Response> {
  const input = await readJson(req, OrderPartsInput);
  if (!input.ok) return input.response;
  const found = await findAll(storage, input.data.parts.map((p) => p.uploadId));
  if (found instanceof Response) return found;
  const facts = found.map((f, k) => partFacts({ id: f.uploadId, name: input.data.parts[k]!.name, lastModifiedMs: input.data.parts[k]!.lastModifiedMs }, f.probed));
  const samples = await mapLimited(found, 3, (f) => sampleSeams(storage.pathFor(f.key), f.probed, req.signal));
  const result = orderParts(facts, compareSeams(samples));
  const body: PartsOrder = {
    confidence: result.confidence,
    summary: result.summary,
    parts: result.parts.map((p) => ({
      uploadId: p.id,
      name: p.name,
      durationSeconds: p.durationSeconds,
      confidence: p.confidence,
      reason: p.reason,
      overlapSeconds: p.overlapSeconds,
      gapSeconds: p.gapSeconds,
    })),
  };
  return json(body);
}

const MP4_VIDEO = new Set(["h264", "hevc", "av1", "mpeg4", "vp9"]);
const MP4_AUDIO = new Set(["aac", "mp3", "ac3", "eac3", "alac", "opus", "flac"]);

/** Files that can be stitched without re-encoding, and the container that holds them; null when they differ. */
export function copyContainer(probes: ProbeResult[]): "mp4" | "mov" | "mkv" | null {
  const sig = (p: ProbeResult) =>
    JSON.stringify([
      p.formatName?.includes("matroska") || p.formatName?.includes("webm") ? "mkv" : "mov",
      p.video?.codec,
      p.video?.width,
      p.video?.height,
      p.video?.pixFmt,
      renderTarget(p.video).fps,
      p.audio?.codec ?? null,
      p.audio?.sampleRate ?? null,
      p.audio?.channels ?? null,
    ]);
  const first = probes[0];
  if (!first?.video || probes.some((p) => sig(p) !== sig(first))) return null;
  if (sig(first).startsWith('["mkv"')) return "mkv";
  const mp4 = MP4_VIDEO.has(first.video.codec ?? "") && (!first.audio || MP4_AUDIO.has(first.audio.codec ?? ""));
  return mp4 ? "mp4" : "mov";
}

/**
 * `POST /api/uploads/join`: join the files, in the order given, into one recording stored as upload
 * `joinId`. Sound the next file repeats is trimmed from the end of the earlier one. Files with the same
 * format are stitched without re-encoding; otherwise they are encoded once to the first file's frame.
 * Idempotent per `joinId`: a retry returns the joined file instead of joining again.
 */
export async function joinUploads(storage: MediaStorage, req: Request): Promise<Response> {
  const input = await readJson(req, JoinPartsInput);
  if (!input.ok) return input.response;
  const { joinId, uploadIds } = input.data;
  if (uploadIds.includes(joinId)) return error(422, "joinId must be new.");
  const doneKey = `uploads/${joinId}/join.json`;
  const existing = await findUpload(storage, joinId);
  if (existing && (await storage.exists(doneKey))) {
    const meta = (await storage.file(doneKey).json()) as { method: JoinResult["method"]; trimmedSeconds: number };
    return json(await joinResult(storage, joinId, existing.key, meta), { status: 200 });
  }

  const found = await findAll(storage, uploadIds);
  if (found instanceof Response) return found;
  if (found.some((f) => !f.probed.video)) return error(422, "One of the files has no video track.");

  // Overlap between each file and the next, measured again here for the order given.
  const samples = await mapLimited(found, 3, (f) => sampleSeams(storage.pathFor(f.key), f.probed, req.signal));
  const parts: JoinPart[] = found.map((f, k) => {
    const next = samples[k + 1];
    const tail = samples[k]!.tail;
    const overlap = next?.head && tail ? findOverlap(tail, next.head, SEAM_AUDIO_RATE) : null;
    return { path: storage.pathFor(f.key), durationSeconds: f.probed.durationSeconds, hasAudio: f.probed.hasAudio, trimEndSeconds: overlap?.seconds ?? 0 };
  });
  const trimmedSeconds = parts.reduce((n, p) => n + p.trimEndSeconds, 0);
  const expected = parts.reduce((n, p) => n + p.durationSeconds, 0) - trimmedSeconds;

  const container = copyContainer(found.map((f) => f.probed));
  const workKey = `uploads/${joinId}/work-${crypto.randomUUID()}`;
  const listPath = await storage.prepareWrite(`${workKey}/parts.ffconcat`);
  let method: JoinResult["method"] = container ? "copy" : "reencode";
  let outKey = `${workKey}/joined.${container ?? "mp4"}`;
  try {
    const check = async (key: string) => {
      const p = await probe(storage.pathFor(key));
      const tolerance = 1 + 0.1 * parts.length;
      if (!p.video || Math.abs(p.durationSeconds - expected) > tolerance) {
        throw new Error(`joined ${p.durationSeconds.toFixed(1)} s, expected ${expected.toFixed(1)} s`);
      }
    };
    if (container) {
      try {
        await Bun.write(listPath, joinListFile(parts));
        await run("ffmpeg", joinCopyArgs(listPath, await storage.prepareWrite(outKey)));
        await check(outKey);
      } catch (err) {
        // A stream copy can still trip on a file's quirks: encode instead.
        console.warn("join: stream copy failed, re-encoding", err instanceof Error ? err.message : err);
        method = "reencode";
        outKey = `${workKey}/joined.mp4`;
      }
    }
    if (method === "reencode") {
      await run("ffmpeg", joinReencodeArgs(parts, renderTarget(found[0]!.probed.video), await storage.prepareWrite(outKey)));
      await check(outKey);
    }
    const finalKey = uploadKey(joinId, outKey.split(".").at(-1)!);
    const stale = await findUpload(storage, joinId);
    if (stale && stale.key !== finalKey) await storage.remove(stale.key);
    await storage.move(outKey, finalKey);
    const meta = { method, trimmedSeconds, uploadIds };
    await storage.write(doneKey, JSON.stringify(meta));
    return json(await joinResult(storage, joinId, finalKey, meta), { status: 201 });
  } catch (err) {
    return error(422, `Couldn't join the files: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    await rm(storage.pathFor(workKey), { recursive: true, force: true });
  }
}

async function joinResult(storage: MediaStorage, joinId: string, key: string, meta: { method: JoinResult["method"]; trimmedSeconds: number }): Promise<JoinResult> {
  const p = await probe(storage.pathFor(key));
  return {
    uploadId: joinId,
    bytes: storage.file(key).size,
    durationSeconds: p.durationSeconds,
    hasAudio: p.hasAudio,
    video: p.video ? { width: p.video.width, height: p.video.height } : null,
    method: meta.method,
    trimmedSeconds: meta.trimmedSeconds,
  };
}
