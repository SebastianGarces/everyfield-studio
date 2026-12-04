import { type Church, churches, type ChurchSettings, churchSettings, type Db, sermons } from "@studio/db";
import { PublishPodcastInput } from "@studio/shared";
import { and, arrayContains, eq, isNotNull } from "drizzle-orm";
import { error, json, readJson } from "../http.ts";
import { enqueueOrRetry } from "../jobs/queue.ts";
import { pendingSteps } from "../jobs/steps.ts";
import type { MediaStorage } from "../media/storage.ts";
import { serveFile } from "../media/serve.ts";
import { ensureCover } from "../podcast/cover.ts";
import { buildPodcastRss } from "../podcast/rss.ts";

export const podcastJobKey = (sermonId: string, revision: number) => `podcast_publish:${sermonId}:r${revision}`;

/**
 * Everything a podcast app fetches lives under `/podcast/<slug>/`: the feed, one MP3 per episode and the cover.
 * Those three are all the public listener serves (see `public.ts`); the paths never reveal storage keys.
 */
const showUrl = (publicBaseUrl: string, slug: string) => `${publicBaseUrl}/podcast/${encodeURIComponent(slug)}`;
export const feedUrl = (publicBaseUrl: string, slug: string) => `${showUrl(publicBaseUrl, slug)}/feed.xml`;
export const episodeUrl = (publicBaseUrl: string, slug: string, sermonId: string, revision: number) =>
  `${showUrl(publicBaseUrl, slug)}/episodes/${sermonId}-r${revision}.mp3`;
export const coverUrl = (publicBaseUrl: string, slug: string) => `${showUrl(publicBaseUrl, slug)}/cover.jpg`;

export interface PodcastConfig {
  publicBaseUrl: string;
  /** itunes:owner email when the church settings have none (`STUDIO_PODCAST_OWNER_EMAIL`). */
  ownerEmail?: string | null;
}

/** `GET /podcast/:slug/feed.xml`: the church's show, every published sermon an episode, newest first. */
export async function podcastFeed(db: Db, storage: MediaStorage, slug: string, config: PodcastConfig): Promise<Response> {
  const [row] = await db
    .select({ church: churches, settings: churchSettings })
    .from(churches)
    .leftJoin(churchSettings, eq(churchSettings.churchId, churches.id))
    .where(eq(churches.slug, slug));
  if (!row) return new Response("podcast not found", { status: 404 });
  const published = await db
    .select()
    .from(sermons)
    .where(and(eq(sermons.churchId, row.church.id), isNotNull(sermons.audioStorageKey), isNotNull(sermons.podcastPublishedAt)));
  const xml = buildPodcastRss(await channelFor(storage, row.church, row.settings, config), published.map((s) => ({
    guid: s.id,
    title: s.title,
    description: [s.title, s.preacher, s.preachedOn].filter(Boolean).join(" · "),
    audioUrl: episodeUrl(config.publicBaseUrl, row.church.slug, s.id, s.podcastEditRevision ?? 0),
    audioBytes: s.audioBytes ?? 0,
    durationSeconds: s.audioDurationSeconds ?? s.durationSeconds ?? 0,
    publishedAt: s.podcastPublishedAt!,
  })));
  return new Response(xml, { headers: { "content-type": "application/rss+xml; charset=utf-8", "cache-control": "no-cache" } });
}

async function channelFor(storage: MediaStorage, church: Church, settings: ChurchSettings | null, config: PodcastConfig) {
  return {
    title: settings?.podcastTitle ?? `${church.name} Sermons`,
    description: settings?.podcastDescription ?? `Sunday sermons from ${church.name}.`,
    author: settings?.podcastAuthor ?? church.name,
    link: config.publicBaseUrl,
    feedUrl: feedUrl(config.publicBaseUrl, church.slug),
    imageUrl: settings?.podcastImageUrl ?? (await ensureCover(storage, church), coverUrl(config.publicBaseUrl, church.slug)),
    language: settings?.podcastLanguage ?? "en-us",
    category: settings?.podcastCategory ?? "Religion & Spirituality",
    subcategory: settings ? settings.podcastSubcategory : "Christianity",
    ownerEmail: settings?.podcastOwnerEmail ?? config.ownerEmail ?? null,
  };
}

/**
 * `GET|HEAD /podcast/<slug>/feed.xml | cover.jpg | episodes/<sermon id>-r<revision>.mp3`, and 404 for anything
 * else: only what the feed links to, and only for sermons published to it. The MP3 and cover honour Range.
 */
export async function podcastPublic(db: Db, storage: MediaStorage, req: Request, config: PodcastConfig): Promise<Response> {
  const notFound = () => new Response("not found", { status: 404 });
  if (req.method !== "GET" && req.method !== "HEAD") return notFound();
  const parts = new URL(req.url).pathname.split("/").filter(Boolean);
  if (parts[0] !== "podcast" || !parts[1]) return notFound();
  let slug: string;
  try {
    slug = decodeURIComponent(parts[1]);
  } catch {
    return notFound();
  }
  const [church] = await db.select().from(churches).where(eq(churches.slug, slug));
  if (!church) {
    // A renamed show: podcast apps follow a 301 and update the feed URL they keep.
    const [renamed] = await db.select({ slug: churches.slug }).from(churches).where(arrayContains(churches.formerSlugs, [slug]));
    if (!renamed) return notFound();
    const location = [config.publicBaseUrl, "podcast", encodeURIComponent(renamed.slug), ...parts.slice(2)].join("/");
    return new Response(null, { status: 301, headers: { location } });
  }
  if (parts.length === 3 && parts[2] === "feed.xml") return podcastFeed(db, storage, slug, config);
  if (parts.length === 3 && parts[2] === "cover.jpg") {
    const key = await ensureCover(storage, church);
    return serveFile(storage.file(key), req);
  }
  const ep = parts.length === 4 && parts[2] === "episodes" ? /^([0-9a-f-]{36})-r(\d+)\.mp3$/.exec(parts[3]!) : null;
  if (!ep) return notFound();
  const [s] = await db
    .select()
    .from(sermons)
    .where(and(eq(sermons.id, ep[1]!), eq(sermons.churchId, church.id), isNotNull(sermons.podcastPublishedAt), isNotNull(sermons.audioStorageKey)));
  if (!s || s.podcastEditRevision !== Number(ep[2]) || !(await storage.exists(s.audioStorageKey!))) return notFound();
  return serveFile(storage.file(s.audioStorageKey!), req);
}

/** `POST /api/sermons/:id/podcast`: the explicit Publish to podcast click. Same edit twice → same job. */
export async function publishPodcast(db: Db, sermonId: string, req: Request): Promise<Response> {
  const input = await readJson(req, PublishPodcastInput);
  if (!input.ok) return input.response;
  const [s] = await db.select().from(sermons).where(eq(sermons.id, sermonId));
  if (!s) return error(404, "sermon not found");
  if (s.status !== "ready" || !s.masterStorageKey) return error(409, "Edit the sermon before publishing it.");
  if (s.editRevision !== input.data.editRevision) return error(409, "The sermon changed since this page loaded. Reload and publish again.");
  const { job, created } = await enqueueOrRetry(db, {
    sermonId,
    kind: "podcast_publish",
    idempotencyKey: podcastJobKey(sermonId, s.editRevision),
    payload: { editRevision: s.editRevision },
    steps: pendingSteps("podcast_publish"),
  });
  return json({ jobId: job.id }, { status: created ? 202 : 200 });
}
