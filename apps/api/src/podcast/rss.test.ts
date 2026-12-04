import { describe, expect, test } from "bun:test";
import { feedProblems } from "../../test/podcast-feed-rules.ts";
import { buildPodcastRss, type PodcastChannel } from "./rss.ts";

const channel: PodcastChannel = {
  title: "Grace & Truth <Sermons>",
  description: "Weekly sermons",
  author: "Demo Church",
  link: "https://studio.example.org",
  feedUrl: "https://studio.example.org/podcast/demo/feed.xml",
  imageUrl: "https://studio.example.org/media/churches/c/podcast/cover.jpg",
  language: "en-us",
  category: "Religion & Spirituality",
  subcategory: "Christianity",
  ownerEmail: "pastor@example.org",
};
const ep = (guid: string, title: string, at: string) => ({
  guid,
  title,
  audioUrl: `https://studio.example.org/media/${guid}.mp3`,
  audioBytes: 1234567,
  durationSeconds: 2658.4,
  publishedAt: new Date(at),
});

describe("podcast RSS", () => {
  test("AC:PODCAST-6 a feed with episodes meets Apple's requirements and carries Spotify's owner email", () => {
    const xml = buildPodcastRss(channel, [ep("a", "Older", "2026-11-22T15:00:00Z"), ep("b", "Who is Like the Lord?", "2026-11-29T15:00:00Z")]);
    expect(feedProblems(xml, { requireOwnerEmail: true })).toEqual([]);
    expect(xml.indexOf("Who is Like the Lord?")).toBeLessThan(xml.indexOf("Older")); // newest first
    expect(xml).toContain('<enclosure url="https://studio.example.org/media/b.mp3" length="1234567" type="audio/mpeg"/>');
    expect(xml).toContain("<itunes:duration>2658</itunes:duration>");
  });

  test("escapes XML special characters, so a title with & or < still parses", () => {
    const xml = buildPodcastRss(channel, [ep("c", "Faith & <Works>", "2026-11-29T15:00:00Z")]);
    expect(xml).toContain("<title>Grace &amp; Truth &lt;Sermons&gt;</title>");
    expect(feedProblems(xml)).toEqual([]);
  });

  test("the rules catch what Apple rejects", () => {
    const bad = buildPodcastRss({ ...channel, imageUrl: "cover", category: "Sermons", ownerEmail: null }, [{ ...ep("d", "", "2026-11-29T15:00:00Z"), audioBytes: 0 }]);
    const problems = feedProblems(bad, { requireOwnerEmail: true });
    expect(problems.some((p) => p.includes("itunes:image"))).toBe(true);
    expect(problems.some((p) => p.includes('"Sermons" is not an Apple category'))).toBe(true);
    expect(problems.some((p) => p.includes("enclosure length"))).toBe(true);
    expect(problems.some((p) => p.includes("<title> missing"))).toBe(true);
    expect(problems.some((p) => p.includes("itunes:owner"))).toBe(true);
  });
});
