import { describe, expect, test } from "bun:test";
import type { PostedVideo } from "@studio/shared";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PostedVideoNote, turnsTooSoonAt, youTubeChoice } from "./youtube-post";

describe("Publish on (#16)", () => {
  const picked = { visibility: "private" as const, scheduled: true, when: "2026-12-06T10:00" };
  const at = new Date(picked.when).getTime();

  test("a time that was fine when picked is too soon once it is under 5 minutes away", () => {
    const early = youTubeChoice(picked, at - 10 * 60_000);
    expect(early.problem).toBeNull();
    expect(early.publishAt).toBe(new Date(at).toISOString());
    // The page asks again at this moment, without anyone touching the form.
    expect(turnsTooSoonAt(early)).toBe(at - 5 * 60_000);
    const later = youTubeChoice(picked, at - 4 * 60_000);
    expect(later).toEqual({ visibility: "private", publishAt: null, problem: "Pick a time at least 5 minutes from now." });
    expect(turnsTooSoonAt(later)).toBeNull();
  });

  test("nothing to wait for without a Publish on time", () => {
    expect(turnsTooSoonAt(youTubeChoice({ ...picked, scheduled: false }, at))).toBeNull();
  });
});

describe("a posted video's links (#32 follow-up)", () => {
  const video: PostedVideo = {
    id: "vid1",
    url: "https://www.youtube.com/watch?v=vid1",
    title: "Who Is My Neighbor?",
    visibility: "public",
    publishAt: null,
    channel: { title: "Vertical Church North", url: "https://www.youtube.com/channel/UC-north" },
  } as PostedVideo;
  /** Each link as [text, href], in the order the pastor reads them. */
  const links = (v: PostedVideo) =>
    [...renderToStaticMarkup(createElement(PostedVideoNote, { video: v, testId: "posted" })).matchAll(/<a [^>]*href="([^"]+)"[^>]*>([^<]+)<\/a>/g)].map((m) => [m[2], m[1]]);

  test("the channel is a link by its own name; the video link says it is the video", () => {
    expect(links(video)).toEqual([
      ["Vertical Church North", "https://www.youtube.com/channel/UC-north"],
      ["View video on YouTube", "https://www.youtube.com/watch?v=vid1"],
    ]);
  });

  test("an older post with no saved channel says YouTube, with only the video's link", () => {
    const html = renderToStaticMarkup(createElement(PostedVideoNote, { video: { ...video, channel: null }, testId: "posted" }));
    expect(html).toContain(`On <span data-testid="posted-channel">YouTube</span> as`);
    expect(links({ ...video, channel: null })).toEqual([["View video on YouTube", "https://www.youtube.com/watch?v=vid1"]]);
  });
});
