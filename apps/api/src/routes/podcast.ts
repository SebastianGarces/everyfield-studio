import { type Church, churches, type ChurchSettings, churchSettings, type Db, sermons } from "@studio/db";
import { PublishPodcastInput } from "@studio/shared";
import { and, eq, isNotNull } from "drizzle-orm";
import { error, json, readJson } from "../http.ts";
import { enqueueOrRetry } from "../jobs/queue.ts";
import { pendingSteps } from "../jobs/steps.ts";
import type { MediaStorage } from "../media/storage.ts";
import { ensureCover } from "../podcast/cover.ts";
import { buildPodcastRss } from "../podcast/rss.ts";

export const podcastJobKey = (sermonId: string, revision: number) => `podcast_publish:${sermonId}:r${revision}`;

export const feedUrl = (publicBaseUrl: string, slug: string) => `${publicBaseUrl}/podcast/${encodeURIComponent(slug)}/feed.xml`;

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
    audioUrl: storage.publicUrl(s.audioStorageKey!),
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
    imageUrl: settings?.podcastImageUrl ?? storage.publicUrl(await ensureCover(storage, church)),
    language: settings?.podcastLanguage ?? "en-us",
    category: settings?.podcastCategory ?? "Religion & Spirituality",
    subcategory: settings ? settings.podcastSubcategory : "Christianity",
    ownerEmail: settings?.podcastOwnerEmail ?? config.ownerEmail ?? null,
  };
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
