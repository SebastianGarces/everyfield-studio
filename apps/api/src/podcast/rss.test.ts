import { describe, expect, test } from "bun:test";
import { buildPodcastRss, formatDuration } from "./rss.ts";

const channel = {
  title: "Grace & Truth <Sermons>",
  description: "Weekly sermons",
  author: "Demo Church",
  link: "http://localhost:3000",
  feedUrl: "http://localhost:3001/podcast/demo/feed.xml",
  language: "en-us",
  category: "Religion & Spirituality",
};

describe("podcast RSS", () => {
  test("escapes XML special characters in titles", () => {
    const xml = buildPodcastRss(channel, []);
    expect(xml).toContain("<title>Grace &amp; Truth &lt;Sermons&gt;</title>");
    expect(xml).not.toContain("<Sermons>");
  });

  test("lists episodes newest first with an audio/mpeg enclosure", () => {
    const xml = buildPodcastRss(channel, [
      { guid: "a", title: "Older", audioUrl: "http://x/a.mp3", audioBytes: 10, durationSeconds: 60, publishedAt: new Date("2026-11-22T15:00:00Z") },
      { guid: "b", title: "Newer", audioUrl: "http://x/b.mp3", audioBytes: 20, durationSeconds: 3725, publishedAt: new Date("2026-11-29T15:00:00Z") },
    ]);
    expect(xml.indexOf("Newer")).toBeLessThan(xml.indexOf("Older"));
    expect(xml).toContain('<enclosure url="http://x/b.mp3" length="20" type="audio/mpeg"/>');
    expect(xml).toContain("<itunes:duration>01:02:05</itunes:duration>");
  });

  test("formats durations as HH:MM:SS", () => {
    expect(formatDuration(0)).toBe("00:00:00");
    expect(formatDuration(2460.4)).toBe("00:41:00");
  });
});
