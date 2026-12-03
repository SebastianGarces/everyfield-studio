import { churches, churchSettings, type Db, sermons } from "@studio/db";
import { and, eq, isNotNull } from "drizzle-orm";
import type { MediaStorage } from "../media/storage.ts";
import { buildPodcastRss } from "../podcast/rss.ts";

export async function podcastFeed(db: Db, storage: MediaStorage, slug: string, publicBaseUrl: string): Promise<Response> {
  const [row] = await db
    .select({ church: churches, settings: churchSettings })
    .from(churches)
    .leftJoin(churchSettings, eq(churchSettings.churchId, churches.id))
    .where(eq(churches.slug, slug));
  if (!row) return new Response("podcast not found", { status: 404 });
  const { church, settings } = row;

  const published = await db
    .select()
    .from(sermons)
    .where(and(eq(sermons.churchId, church.id), isNotNull(sermons.audioStorageKey), isNotNull(sermons.podcastPublishedAt)));

  const xml = buildPodcastRss(
    {
      title: settings?.podcastTitle ?? `${church.name} Sermons`,
      description: settings?.podcastDescription ?? `Sermons from ${church.name}`,
      author: settings?.podcastAuthor ?? church.name,
      link: publicBaseUrl,
      feedUrl: `${publicBaseUrl}/podcast/${church.slug}/feed.xml`,
      imageUrl: settings?.podcastImageUrl,
      language: settings?.podcastLanguage ?? "en-us",
      category: settings?.podcastCategory ?? "Religion & Spirituality",
    },
    published.map((s) => ({
      guid: s.id,
      title: s.title,
      description: s.preacher ? `${s.title} — ${s.preacher}` : s.title,
      audioUrl: storage.publicUrl(s.audioStorageKey!),
      audioBytes: s.audioBytes ?? 0,
      durationSeconds: s.durationSeconds ?? 0,
      publishedAt: s.podcastPublishedAt!,
    })),
  );
  return new Response(xml, { headers: { "content-type": "application/rss+xml; charset=utf-8" } });
}
