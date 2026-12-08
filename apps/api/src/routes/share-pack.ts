import { churches, churchSettings, clips, sermons } from "@studio/db";
import { clipFileNames, POST_GUIDE_NAME, postGuide, postingOrder, sharePackName } from "@studio/shared";
import { and, eq } from "drizzle-orm";
import type { AppDeps } from "../app.ts";
import { error } from "../http.ts";
import { type ZipEntry, ZipTooLargeError, zipStream } from "../media/zip.ts";

/** `attachment` with the UTF-8 name for browsers, and an ASCII stand-in for anything older. */
export function attachmentHeader(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, "").replace(/["\\]/g, "") || "clips.zip";
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

/**
 * `GET /api/sermons/:id/share-pack.zip`: every finished clip of the current edit, as the files Post to YouTube sends
 * (captions burned in), numbered in posting order, with a post guide of the hand-edited titles and post text and where
 * each clip stands on YouTube. Only a download: nothing is posted or marked, and nothing goes to any cloud.
 */
export async function sharePackDownload({ db, storage }: Pick<AppDeps, "db" | "storage">, sermonId: string, { maxBytes }: { maxBytes?: number } = {}): Promise<Response> {
  const [s] = await db.select().from(sermons).where(eq(sermons.id, sermonId));
  if (!s) return error(404, "sermon not found");
  const [rows, church, settings] = await Promise.all([
    db.select().from(clips).where(and(eq(clips.sermonId, s.id), eq(clips.editRevision, s.editRevision))),
    db.select().from(churches).where(eq(churches.id, s.churchId)).then((r) => r[0]),
    db.select().from(churchSettings).where(eq(churchSettings.churchId, s.churchId)).then((r) => r[0]),
  ]);
  const finished = [];
  for (const c of rows) if (c.status === "ready" && c.storageKey && (await storage.exists(c.storageKey))) finished.push(c);
  if (finished.length === 0) return error(409, "This edit has no finished clips yet.");

  const ordered = postingOrder(finished);
  const fileNames = clipFileNames(ordered);
  const folder = sharePackName(s.title, s.preachedOn);
  const guide = postGuide({
    sermonTitle: s.title,
    sundayDate: s.preachedOn,
    churchName: church?.name ?? null,
    timeZone: settings?.timezone ?? "America/New_York",
    clips: ordered.map((c) => ({
      title: c.title,
      startSeconds: c.startSeconds,
      socialCaption: c.socialCaption,
      youtube:
        c.youtubeVideoId || c.youtubeUploadUri
          ? { videoId: c.youtubeUploadUri ? null : c.youtubeVideoId, title: c.youtubeTitle, visibility: c.youtubeVisibility, publishAt: c.youtubePublishAt }
          : null,
    })),
    fileNames,
    leftOut: rows.length - finished.length,
    now: new Date(),
  });
  const entries: ZipEntry[] = [
    // The byte-order mark makes browsers and older Notepad read the file as UTF-8 (dashes, accents, emoji).
    { name: `${folder}/${POST_GUIDE_NAME}`, text: `\uFEFF${guide}` },
    ...ordered.map((c, i) => ({ name: `${folder}/${fileNames[i]}`, path: storage.pathFor(c.storageKey!) })),
  ];
  try {
    const zip = await zipStream(entries, { maxBytes });
    // No Content-Length: Bun.serve sends a streamed body chunked whatever it says (see `zipStream`).
    return new Response(zip.stream, {
      headers: {
        "content-type": "application/zip",
        "content-disposition": attachmentHeader(`${folder}.zip`),
        "cache-control": "no-store",
      },
    });
  } catch (err) {
    if (err instanceof ZipTooLargeError) return error(413, "These clips are too big for one zip. Download them one at a time.");
    throw err;
  }
}
