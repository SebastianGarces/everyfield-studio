/** Podcast RSS 2.0 + iTunes namespace feed. Pure: rows in, XML out. */

export interface PodcastChannel {
  title: string;
  description: string;
  author: string;
  link: string;
  feedUrl: string;
  imageUrl?: string | null;
  language: string;
  category: string;
}

export interface PodcastEpisode {
  guid: string;
  title: string;
  description?: string | null;
  audioUrl: string;
  audioBytes: number;
  durationSeconds: number;
  publishedAt: Date;
}

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function formatDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return [h, m, sec].map((n) => String(n).padStart(2, "0")).join(":");
}

export function buildPodcastRss(channel: PodcastChannel, episodes: PodcastEpisode[]): string {
  const e = escapeXml;
  const items = [...episodes]
    .sort((a, b) => b.publishedAt.getTime() - a.publishedAt.getTime())
    .map(
      (ep) => `    <item>
      <title>${e(ep.title)}</title>
      <description>${e(ep.description ?? ep.title)}</description>
      <guid isPermaLink="false">${e(ep.guid)}</guid>
      <pubDate>${ep.publishedAt.toUTCString()}</pubDate>
      <enclosure url="${e(ep.audioUrl)}" length="${ep.audioBytes}" type="audio/mpeg"/>
      <itunes:duration>${formatDuration(ep.durationSeconds)}</itunes:duration>
      <itunes:explicit>false</itunes:explicit>
    </item>`,
    )
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${e(channel.title)}</title>
    <link>${e(channel.link)}</link>
    <atom:link href="${e(channel.feedUrl)}" rel="self" type="application/rss+xml"/>
    <description>${e(channel.description)}</description>
    <language>${e(channel.language)}</language>
    <itunes:author>${e(channel.author)}</itunes:author>
    <itunes:category text="${e(channel.category)}"/>
    <itunes:explicit>false</itunes:explicit>${channel.imageUrl ? `\n    <itunes:image href="${e(channel.imageUrl)}"/>` : ""}
${items}
  </channel>
</rss>
`;
}
