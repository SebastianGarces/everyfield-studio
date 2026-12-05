import { bumpers, churches, churchSettings, clips, type Db, sermons, youtubeConnections } from "@studio/db";
import { type ChurchDetail, DeleteChurchInput, type DeleteChurchResult } from "@studio/shared";
import { count, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import { error, json, readJson } from "../http.ts";
import { churchDir, type MediaStorage, sermonDir, uploadDirOf } from "../media/storage.ts";
import { revokeToken, type YouTubeApi } from "../youtube/google.ts";

export interface DeleteDeps {
  db: Db;
  storage: MediaStorage;
  youtube: YouTubeApi | null;
}

/** `GET /api/churches/:id`: the church and a count of what Studio holds for it. */
export async function getChurch(db: Db, churchId: string): Promise<Response> {
  const [church] = await db.select({ id: churches.id, name: churches.name, slug: churches.slug }).from(churches).where(eq(churches.id, churchId));
  if (!church) return error(404, "church not found");
  const [s] = await db
    .select({
      sermons: count(),
      podcastEpisodes: sql<number>`count(*) filter (where ${sermons.podcastPublishedAt} is not null)::int`,
      sermonVideos: sql<number>`count(*) filter (where ${sermons.youtubeVideoId} is not null)::int`,
    })
    .from(sermons)
    .where(eq(sermons.churchId, churchId));
  const [c] = await db
    .select({ clips: count(), clipVideos: sql<number>`count(*) filter (where ${clips.youtubeVideoId} is not null)::int` })
    .from(clips)
    .innerJoin(sermons, eq(sermons.id, clips.sermonId))
    .where(eq(sermons.churchId, churchId));
  const [conn] = await db.select({ title: youtubeConnections.channelTitle }).from(youtubeConnections).where(eq(youtubeConnections.churchId, churchId));
  const body: ChurchDetail = {
    ...church,
    holds: {
      sermons: s?.sermons ?? 0,
      clips: c?.clips ?? 0,
      podcastEpisodes: s?.podcastEpisodes ?? 0,
      youtubeVideos: (s?.sermonVideos ?? 0) + (c?.clipVideos ?? 0),
      youtubeChannel: conn?.title ?? null,
    },
  };
  return json(body);
}

/**
 * The upload folders a set of raw recordings and opening/closing clips live in, plus the part files a joined
 * recording was made from (listed in its `join.json`).
 */
async function uploadDirs(storage: MediaStorage, keys: (string | null)[]): Promise<Set<string>> {
  const dirs = new Set<string>();
  for (const key of keys) {
    const dir = key ? uploadDirOf(key) : null;
    if (!dir) continue;
    dirs.add(dir);
    const join = storage.file(`${dir}/join.json`);
    if (await join.exists()) {
      const meta = (await join.json().catch(() => ({}))) as { uploadIds?: unknown };
      for (const id of Array.isArray(meta.uploadIds) ? meta.uploadIds : []) {
        const part = typeof id === "string" ? uploadDirOf(`uploads/${id}/x`) : null;
        if (part) dirs.add(part);
      }
    }
  }
  return dirs;
}

/** Drop the folders a remaining sermon or opening/closing clip still points at; those files are not ours to delete. */
async function withoutStillUsed(db: Db, storage: MediaStorage, dirs: Set<string>): Promise<string[]> {
  if (dirs.size === 0) return [];
  const live = [
    ...(await db.select({ key: sermons.rawStorageKey }).from(sermons).where(isNotNull(sermons.rawStorageKey))).map((r) => r.key),
    ...(await db.select({ key: bumpers.storageKey }).from(bumpers)).map((r) => r.key),
  ];
  const used = await uploadDirs(storage, live);
  return [...dirs].filter((d) => !used.has(d));
}

/**
 * `DELETE /api/sermons/:id`: delete a sermon and everything made from it: the recording (and the part files it was
 * joined from), the edited video and audio, the transcript, clips, thumbnails and jobs, and an opening or closing
 * clip no other sermon uses. Rows go first, in one transaction, so the sermon disappears at once; then the files.
 * Videos already on YouTube stay there. Deleting twice is fine.
 */
export async function deleteSermon(deps: DeleteDeps, sermonId: string): Promise<Response> {
  const { db, storage } = deps;
  const gone = await db.transaction(async (tx) => {
    const [s] = await tx.delete(sermons).where(eq(sermons.id, sermonId)).returning();
    if (!s) return null;
    const bumperIds = [s.openingBumperId, s.closingBumperId].filter((id): id is string => Boolean(id));
    let freed: string[] = [];
    if (bumperIds.length) {
      // An opening or closing clip goes with its sermon unless another sermon uses it or it is the church's default.
      const [settings] = await tx.select().from(churchSettings).where(eq(churchSettings.churchId, s.churchId));
      const defaults = [settings?.defaultOpeningBumperId, settings?.defaultClosingBumperId].filter((id): id is string => Boolean(id));
      const inUse = await tx
        .select({ a: sermons.openingBumperId, b: sermons.closingBumperId })
        .from(sermons)
        .where(or(inArray(sermons.openingBumperId, bumperIds), inArray(sermons.closingBumperId, bumperIds)));
      const keep = new Set([...defaults, ...inUse.flatMap((r) => [r.a, r.b])]);
      const drop = bumperIds.filter((id) => !keep.has(id));
      if (drop.length) freed = (await tx.delete(bumpers).where(inArray(bumpers.id, drop)).returning()).map((b) => b.storageKey);
    }
    return { sermon: s, files: [s.rawStorageKey, ...freed] };
  });
  if (!gone) return new Response(null, { status: 204 });
  await storage.removeTree(sermonDir(gone.sermon.churchId, gone.sermon.id));
  for (const dir of await withoutStillUsed(db, storage, await uploadDirs(storage, gone.files))) await storage.removeTree(dir);
  return new Response(null, { status: 204 });
}

const sameName = (a: string, b: string) => a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase();

/**
 * `DELETE /api/churches/:id` with `{ confirmName }`: delete the church and everything Studio holds for it: every
 * sermon with its recording, transcript, clips and files, the opening and closing clips, settings, the podcast feed,
 * and the YouTube connection, whose access Google is asked to take back first. Videos already on YouTube stay.
 */
export async function deleteChurch(deps: DeleteDeps, churchId: string, req: Request): Promise<Response> {
  const input = await readJson(req, DeleteChurchInput);
  if (!input.ok) return input.response;
  const { db, storage } = deps;
  const [church] = await db.select().from(churches).where(eq(churches.id, churchId));
  if (!church) return error(404, "church not found");
  if (!sameName(input.data.confirmName, church.name)) return error(422, `Type the church's name, ${church.name}, to delete it.`);

  // Ask Google first, while the token is still here. If Google can't be reached the tokens are deleted anyway.
  const [conn] = await db.select().from(youtubeConnections).where(eq(youtubeConnections.churchId, churchId));
  let youtube: DeleteChurchResult["youtube"] = "not_connected";
  if (conn) {
    // The stored token is ciphertext (token-vault.ts): Google must get the token itself, or it answers
    // invalid_token, which revokeToken counts as already revoked. One that can't be opened is reported as not
    // revoked, so the page tells the pastor to remove access by hand.
    let token: string | null = null;
    try {
      token = deps.youtube ? deps.youtube.vault.open(conn.refreshToken, churchId, "refresh_token") : null;
    } catch (err) {
      console.error("delete church: the stored YouTube token can't be opened, so Google isn't asked to forget it", err);
    }
    youtube = deps.youtube && token && (await revokeToken(deps.youtube, token)) ? "revoked" : "unreachable";
  }

  const files = await db.transaction(async (tx) => {
    const rows = await tx.select({ key: sermons.rawStorageKey }).from(sermons).where(eq(sermons.churchId, churchId));
    const clipFiles = await tx.select({ key: bumpers.storageKey }).from(bumpers).where(eq(bumpers.churchId, churchId));
    // Everything else hangs off the church and cascades: settings, connection, sermons, clips, jobs.
    await tx.delete(churches).where(eq(churches.id, churchId));
    return [...rows.map((r) => r.key), ...clipFiles.map((r) => r.key)];
  });
  await storage.removeTree(churchDir(churchId));
  for (const dir of await withoutStillUsed(db, storage, await uploadDirs(storage, files))) await storage.removeTree(dir);
  const body: DeleteChurchResult = { youtube };
  return json(body);
}
