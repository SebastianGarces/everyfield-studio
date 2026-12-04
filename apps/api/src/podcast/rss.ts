/**
 * Podcast RSS 2.0 + iTunes namespace feed that Apple Podcasts and Spotify both accept. Pure: rows in, XML out.
 * Apple's required tags: channel title, description, itunes:image, language, itunes:category, itunes:explicit;
 * item title, enclosure (url, length, type), guid. Spotify additionally verifies ownership through the
 * itunes:owner email. `rss.test.ts` checks every one of them.
 */

export interface PodcastChannel {
  title: string;
  description: string;
  author: string;
  link: string;
  feedUrl: string;
  /** Square JPEG/PNG, 1400–3000 px (Apple). */
  imageUrl: string;
  language: string;
  category: string;
  subcategory?: string | null;
  ownerEmail?: string | null;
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

export function buildPodcastRss(channel: PodcastChannel, episodes: PodcastEpisode[]): string {
  const e = escapeXml;
  const items = [...episodes]
    .sort((a, b) => b.publishedAt.getTime() - a.publishedAt.getTime())
    .map(
      (ep) => `    <item>
      <title>${e(ep.title)}</title>
      <itunes:title>${e(ep.title)}</itunes:title>
      <description>${e(ep.description ?? ep.title)}</description>
      <guid isPermaLink="false">${e(ep.guid)}</guid>
      <pubDate>${ep.publishedAt.toUTCString()}</pubDate>
      <enclosure url="${e(ep.audioUrl)}" length="${ep.audioBytes}" type="audio/mpeg"/>
      <itunes:duration>${Math.max(1, Math.round(ep.durationSeconds))}</itunes:duration>
      <itunes:episodeType>full</itunes:episodeType>
      <itunes:explicit>false</itunes:explicit>
    </item>`,
    )
    .join("\n");
  const category = channel.subcategory
    ? `<itunes:category text="${e(channel.category)}">\n      <itunes:category text="${e(channel.subcategory)}"/>\n    </itunes:category>`
    : `<itunes:category text="${e(channel.category)}"/>`;
  const owner = channel.ownerEmail
    ? `\n    <itunes:owner>\n      <itunes:name>${e(channel.author)}</itunes:name>\n      <itunes:email>${e(channel.ownerEmail)}</itunes:email>\n    </itunes:owner>`
    : "";
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${e(channel.title)}</title>
    <link>${e(channel.link)}</link>
    <atom:link href="${e(channel.feedUrl)}" rel="self" type="application/rss+xml"/>
    <description>${e(channel.description)}</description>
    <language>${e(channel.language)}</language>
    <itunes:author>${e(channel.author)}</itunes:author>${owner}
    <itunes:image href="${e(channel.imageUrl)}"/>
    ${category}
    <itunes:explicit>false</itunes:explicit>
    <itunes:type>episodic</itunes:type>
${items}
  </channel>
</rss>
`;
}
