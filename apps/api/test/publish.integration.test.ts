/**
 * Slice 1 part 2 end to end, through the public HTTP routes and the real worker, on a throwaway Postgres and a
 * temp media folder: Make clips (criteria 7, 8), Publish to YouTube against a local fake of Google (criterion 5),
 * Publish to podcast and its feed (criterion 6). Media is synthetic (ffmpeg lavfi), so the transcriber is a
 * stand-in that "hears" known sentences at known times; the real whisper.cpp run is in the PR's proof.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { aiUsage, churches, churchSettings, processingJobs, youtubeConnections } from "@studio/db";
import { createTestDatabase } from "@studio/db/testing";
import type { AiUsageSummary, ClipSummary, SermonDetail, TranscriptResponse, WaveformResponse } from "@studio/shared";
import { eq } from "drizzle-orm";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app.ts";
import { createPublicApp } from "../src/public.ts";
import { COPY_SYSTEM } from "../src/ai/copy.ts";
import type { AiBackend } from "../src/ai/model.ts";
import { JUDGE_RUBRIC } from "../src/clips/judge.ts";
import type { Transcriber, TranscriptSegment } from "../src/edit/transcriber.ts";
import { handlers } from "../src/jobs/handlers/index.ts";
import { runOnce } from "../src/jobs/worker.ts";
import { probe } from "../src/media/ffmpeg.ts";
import { createLocalStorage } from "../src/media/storage.ts";
import type { YouTubeApi } from "../src/youtube/google.ts";
import { makeService, serviceLayout } from "./fixtures.ts";
import { feedProblems } from "./podcast-feed-rules.ts";

const tdb = await createTestDatabase();
const hasFfmpeg = Bun.which("ffmpeg") !== null && Bun.which("ffprobe") !== null;
const mediaDir = await mkdtemp(join(tmpdir(), "studio-publish-"));

/** A fake of the three Google endpoints Studio calls, recording every request. */
function fakeGoogle() {
  const calls: { method: string; path: string; body?: unknown; headers: Record<string, string> }[] = [];
  let received = 0;
  let interruptedOnce = false;
  let chunks = 0;
  let rejectToken = "";
  const server: Bun.Server<undefined> = Bun.serve({
    port: 0,
    async fetch(req): Promise<Response> {
      const url = new URL(req.url);
      const headers = Object.fromEntries(req.headers);
      if (url.pathname === "/token") {
        const form = new URLSearchParams(await req.text());
        calls.push({ method: "POST", path: "/token", body: Object.fromEntries(form), headers });
        if (form.get("grant_type") === "authorization_code" && form.get("code") !== "good-code") return Response.json({ error: "invalid_grant" }, { status: 400 });
        return Response.json({ access_token: `at-${calls.length}`, expires_in: 3600, refresh_token: "rt-1", scope: "youtube.upload youtube.readonly" });
      }
      if (url.pathname === "/youtube/v3/channels") {
        calls.push({ method: "GET", path: url.pathname + url.search, headers });
        return Response.json({ items: [{ id: "UC-vertical-test", snippet: { title: "Vertical Church (test)" } }] });
      }
      if (url.pathname === "/upload/youtube/v3/videos" && req.method === "POST") {
        const body = await req.json();
        calls.push({ method: "POST", path: url.pathname + url.search, body, headers });
        return new Response(null, { status: 200, headers: { location: `${server.url}session/abc` } });
      }
      if (url.pathname === "/session/abc" && req.method === "PUT") {
        const range = req.headers.get("content-range") ?? "";
        const bytes = (await req.arrayBuffer()).byteLength;
        calls.push({ method: "PUT", path: url.pathname, headers });
        const kept = () => new Response(null, { status: 308, headers: received ? { range: `bytes=0-${received - 1}` } : {} });
        if (range.startsWith("bytes */")) return kept();
        // The access token "expires" mid-upload once: Studio must refresh it, not resend the same one.
        if (headers.authorization === rejectToken) return Response.json({ error: { message: "Invalid Credentials" } }, { status: 401 });
        const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(range);
        if (!m || Number(m[1]) !== received || Number(m[2]) - Number(m[1]) + 1 !== bytes) return new Response("bad range", { status: 400 });
        chunks++;
        // The second chunk "drops" after half: YouTube answers 308 with what it kept, Studio resumes from there.
        if (chunks === 2 && !interruptedOnce) {
          interruptedOnce = true;
          received += Math.floor(bytes / 2);
          rejectToken = headers.authorization!;
          return kept();
        }
        received += bytes;
        if (received < Number(m[3])) return kept();
        return Response.json({ id: "vid-123", status: { privacyStatus: "private" } }, { status: 201 });
      }
      return new Response("not found", { status: 404 });
    },
  });
  const api: YouTubeApi = {
    clientId: "test-client",
    clientSecret: "test-secret",
    redirectUri: "http://localhost:3000/api/youtube/callback",
    authUrl: `${server.url}auth`,
    tokenUrl: `${server.url}token`,
    apiBase: `${server.url}youtube/v3`,
    uploadUrl: `${server.url}upload/youtube/v3/videos`,
    chunkBytes: 256 * 1024,
  };
  return { api, calls, received: () => received, chunks: () => chunks, stop: () => server.stop(true) };
}

/** Hears sentences every 0.4 s per word, starting 1 s into whatever it is given. */
function fakeTranscriber(): Transcriber {
  const sentences = [
    "What does God want from you?",
    "He has told you what is good.",
    "Do justice, love mercy, and walk humbly.",
    "We looked at the first point of the passage today.",
    "You were never meant to carry this alone.",
  ];
  return {
    name: "test transcriber",
    async transcribe(_wav, range, _dir, opts) {
      expect(opts?.granularity).toBe("word");
      const out: TranscriptSegment[] = [];
      let t = range.startSeconds + 1;
      let i = 0;
      while (t < range.endSeconds - 3) {
        for (const w of sentences[i++ % sentences.length]!.split(" ")) {
          if (t >= range.endSeconds - 3) break;
          out.push({ startSeconds: t, endSeconds: t + 0.3, text: w });
          t += 0.4;
        }
        t += 0.6;
      }
      return out;
    },
  };
}

/**
 * Stands in for the language model. As the clip judge: runs of whole sentences of 32+ s, one sentence apart.
 * As the copywriter: copy that passes every check, with chapters at sentences 0, 10 and 20.
 */
function fakeModel(): AiBackend {
  const usage = { model: "test-model-1", inputTokens: 1000, outputTokens: 200, cacheReadTokens: 50, cacheCreationTokens: 10, costUsd: 0.0125 };
  return {
    name: "test model",
    async complete(input) {
      return { output: answer(input), usage };
    },
  };
}

function answer({ system, prompt }: { system: string; prompt: string }): unknown {
  {
    {
      if (system === JUDGE_RUBRIC) {
        const sentences = [...prompt.matchAll(/^\[(\d+)\] ([\d.]+)-([\d.]+) /gm)].map((m) => ({ startSeconds: Number(m[2]), endSeconds: Number(m[3]) }));
        const clips: Record<string, unknown>[] = [];
        for (let i = 0, j = 0; j < sentences.length && clips.length < 3; j++) {
          if (sentences[j]!.endSeconds - sentences[i]!.startSeconds < 32) continue;
          const n: number = clips.length + 1;
          clips.push({ firstSentence: i, lastSentence: j, standalone: 4, punch: 4, hook: 4, ending: 4, noDanglingReferences: 4, reason: `Judge reason ${n}.`, title: `Judge pick ${n}` });
          i = j += 2;
        }
        return { clips };
      }
      expect(system).toBe(COPY_SYSTEM);
      const ids = [...prompt.matchAll(/<clip id="([^"]+)"/g)].map((m) => m[1]!);
      return {
        youtube: {
          title: "Who Is Like the Lord? | Micah 7",
          summary: "God is near to the humble. He asks us to do justice and love mercy.",
          scripture: [], // the synthetic sermon cites none
          chapters: [{ startSentence: 0, label: "Welcome" }, { startSentence: 10, label: "What God wants" }, { startSentence: 20, label: "Not alone" }],
        },
        clips: ids.map((id, i) => ({ id, title: `Post title ${i + 1}`, caption: `Caption ${i + 1}.`, hashtags: ["faith", "#Micah", "#church"] })),
      };
    }
  }
}
const google = fakeGoogle();
afterAll(async () => {
  google.stop();
  await tdb?.drop();
  await rm(mediaDir, { recursive: true, force: true });
});

const BASE = "http://studio.test";

describe.skipIf(!tdb || !hasFfmpeg)("publish + clips (throwaway Postgres, fake Google)", () => {
  const db = tdb!.db;
  const storage = createLocalStorage(mediaDir, BASE);
  const transcriber = async () => fakeTranscriber();
  const app = createApp({ db, storage, publicBaseUrl: BASE, version: "test", youtube: google.api, podcastOwnerEmail: "media@example.org", transcriber });
  const call = (path: string, init?: RequestInit) => app(new Request(`${BASE}${path}`, init));
  const send = (method: string, path: string, body: unknown) => call(path, { method, body: JSON.stringify(body) });
  const detail = async (id: string) => (await (await call(`/api/sermons/${id}`)).json()) as SermonDetail;
  const work = async () => {
    let n = 0;
    while (await runOnce(db, storage, handlers, "test-worker", { youtube: google.api, transcriber, ai: async () => fakeModel() })) n++;
    return n;
  };

  test(
    "AC:CLIPS-7 AC:CAPTION-8 AC:CLIP-TRIM-1 AC:YOUTUBE-5 AC:PODCAST-6 make clips, fix a caption, trim a clip, publish to YouTube and the podcast, each only on click",
    async () => {
      const [church] = await db.insert(churches).values({ name: "Vertical Test Church", slug: "vertical-test" }).returning();
      await db.insert(churchSettings).values({ churchId: church!.id });

      // A ready sermon: about 2:45 of sermon speech between songs.
      const layout = serviceLayout({ songSeconds: 8, announcementSeconds: 4, segments: 11, segmentSeconds: 15, pauseSeconds: 1, outroSeconds: 6 });
      const raw = join(mediaDir, "service.mp4");
      await makeService(raw, layout, "640x360");
      const uploadId = crypto.randomUUID();
      expect((await call(`/api/uploads/${uploadId}?name=service.mp4`, { method: "PUT", body: Bun.file(raw) })).status).toBe(201);
      const { id } = (await (await send("POST", "/api/sermons", { churchId: church!.id, title: "Who is Like the Lord?", rawUploadId: uploadId })).json()) as { id: string };
      await send("POST", `/api/sermons/${id}/edit`, { baseRevision: 0 });
      expect(await work()).toBe(1);
      let d = await detail(id);
      expect(d.status).toBe("ready");

      // Nothing publishes on its own: no Google call, no publish job, no episode.
      expect(google.calls).toHaveLength(0);
      expect(d.publishing.youtube).toMatchObject({ configured: true, channel: null, video: null, job: null });
      expect(d.publishing.podcast).toMatchObject({ episode: null, job: null, feedUrl: `${BASE}/podcast/vertical-test/feed.xml` });
      expect(d.publishing.clips).toMatchObject({ transcriber: "test transcriber", clips: [], job: null });

      // ── Criterion 7: Make clips ──
      const make = await send("POST", `/api/sermons/${id}/clips`, { editRevision: d.editRevision });
      const again = await send("POST", `/api/sermons/${id}/clips`, { editRevision: d.editRevision });
      expect([make.status, again.status]).toEqual([202, 200]);
      await work();
      d = await detail(id);
      const clips = d.publishing.clips.clips;
      expect(clips.length).toBeGreaterThanOrEqual(3);
      expect(clips.length).toBeLessThanOrEqual(5);
      // The AI judge chose them (its reasons show), AI copy titled them and wrote their social captions, and the
      // steps say so. The YouTube form gets a suggested title and description: nothing was published.
      expect(clips.map((c) => [c.title, c.reason, c.socialCaption])).toEqual(
        [1, 2, 3].map((n) => [`Post title ${n}`, `Judge reason ${n}.`, `Caption ${n}.\n\n#faith #Micah #church`]),
      );
      const steps = d.publishing.clips.job!.steps;
      expect(steps.find((s) => s.key === "pick_moments")?.detail).toMatch(/^3 clips, .*\. Chosen by AI judge, test model$/);
      expect(steps.find((s) => s.key === "write_copy")).toMatchObject({ status: "done", detail: "Written by AI, test model" });
      // Every AI call was recorded under this sermon, through the one wrapper, with what the backend reported.
      const usage = await db.select().from(aiUsage).where(eq(aiUsage.sermonId, id));
      expect(usage.map((u) => u.feature).sort()).toEqual(["clip_judge", "publishing_copy"]);
      for (const u of usage) {
        expect(u).toMatchObject({ backend: "test model", model: "test-model-1", inputTokens: 1000, outputTokens: 200, cacheReadTokens: 50, cacheCreationTokens: 10, costUsd: 0.0125, ok: true, error: null });
        expect(u.durationMs).toBeGreaterThanOrEqual(0);
      }
      const shown = (await (await call(`/api/ai-usage?sermonId=${id}`)).json()) as AiUsageSummary;
      expect(shown.sermon).toMatchObject({ calls: 2, failedCalls: 0, costUsd: 0.025, inputTokens: 2000, outputTokens: 400 });
      expect(shown.sermon!.byFeature.map((f) => f.feature).sort()).toEqual(["clip_judge", "publishing_copy"]);
      expect(shown.all.costUsd).toBeGreaterThanOrEqual(0.025);
      expect(d.publishing.youtube.suggestion).toEqual({
        title: "Who Is Like the Lord? | Micah 7",
        description: expect.stringMatching(/^God is near to the humble\. He asks us to do justice and love mercy\.\n\nChapters\n0:00 Welcome\n\d+:\d\d What God wants\n\d+:\d\d Not alone\n\nVertical Test Church$/),
        by: "test model",
      });
      expect(google.calls).toHaveLength(0);
      // The pastor edits a clip's post text; it is saved as typed.
      const post = await send("PUT", `/api/clips/${clips[0]!.id}/post`, { title: "My title", socialCaption: "My caption #grace" });
      expect(((await post.json()) as ClipSummary)).toMatchObject({ title: "My title", socialCaption: "My caption #grace" });
      for (const c of clips) {
        expect(c.status).toBe("ready");
        expect(c.captions.length).toBeGreaterThan(5);
        const file = await probe(storage.pathFor(decodeURIComponent(c.url!.slice("/media/".length))));
        expect(file.video).toMatchObject({ width: 1080, height: 1920 });
        expect(file.hasAudio).toBe(true);
        expect(file.durationSeconds).toBeGreaterThanOrEqual(29.5);
        expect(file.durationSeconds).toBeLessThanOrEqual(60.5);
      }
      // Captions are burned in: mid-caption, the caption strip has white letter pixels (testsrc has none there).
      const first = clips[0]!;
      const at = (first.captions[0]!.startSeconds + first.captions[0]!.endSeconds) / 2;
      const strip = await run([
        "ffmpeg", "-v", "error", "-ss", at.toFixed(2), "-i", storage.pathFor(decodeURIComponent(first.url!.slice(7))),
        "-frames:v", "1", "-vf", "crop=1080:360:0:1260,format=gray,scale=108:36", "-f", "rawvideo", "-",
      ]);
      expect(strip.filter((v) => v > 240).length).toBeGreaterThan(20); // white caption letters
      // Download: the same file as an attachment.
      const dl = await call(`${first.url}?download=clip-1.mp4`, { headers: { range: "bytes=0-99" } });
      expect(dl.status).toBe(206);
      expect(dl.headers.get("content-disposition")).toBe('attachment; filename="clip-1.mp4"');

      // Remove a clip: gone from the list and from disk; removing twice is fine.
      const removed = clips.at(-1)!;
      expect((await call(`/api/clips/${removed.id}`, { method: "DELETE" })).status).toBe(204);
      expect((await call(`/api/clips/${removed.id}`, { method: "DELETE" })).status).toBe(204);
      expect((await call(removed.url!)).status).toBe(404);
      expect((await detail(id)).publishing.clips.clips.map((c) => c.id)).not.toContain(removed.id);

      // ── Criterion 8: fix a caption, re-render ──
      const texts = first.captions.map((l) => l.text);
      texts[0] = "Micah says";
      const fixed = await send("PUT", `/api/clips/${first.id}/captions`, { captionRevision: 0, texts });
      expect(fixed.status).toBe(202);
      const stale = await send("PUT", `/api/clips/${first.id}/captions`, { captionRevision: 0, texts }); // double click
      expect(((await stale.json()) as ClipSummary).captionRevision).toBe(1);
      expect(await work()).toBe(1);
      const after = (await detail(id)).publishing.clips.clips.find((c) => c.id === first.id)!;
      expect(after).toMatchObject({ status: "ready", captionRevision: 1 });
      expect(after.captions[0]!.text).toBe("MICAH SAYS");
      expect(after.url).not.toBe(first.url);
      expect((await call(first.url!)).status).toBe(404); // the old render is replaced

      // ── Trim: the editor reads the transcript and waveform, then a save re-renders once at the new range ──
      const transcript = (await (await call(`/api/sermons/${id}/transcript?revision=${d.editRevision}`)).json()) as TranscriptResponse;
      expect(transcript.words.length).toBeGreaterThan(50);
      const wave = (await (await call(`/api/sermons/${id}/waveform?revision=${d.editRevision}`)).json()) as WaveformResponse;
      expect(Buffer.from(wave.peaks, "base64").length).toBeCloseTo(d.durationSeconds! * wave.peaksPerSecond, -2);
      expect(after.framing).not.toBeNull();
      const tooShort = await send("PUT", `/api/clips/${first.id}/window`, { captionRevision: 1, startSeconds: after.startSeconds, endSeconds: after.startSeconds + 10 });
      expect(tooShort.status).toBe(422);
      const window = { startSeconds: after.startSeconds + 2, endSeconds: after.startSeconds + 32 };
      expect((await send("PUT", `/api/clips/${first.id}/window`, { captionRevision: 1, ...window })).status).toBe(202);
      const trimTwice = await send("PUT", `/api/clips/${first.id}/window`, { captionRevision: 1, ...window }); // double click
      expect(((await trimTwice.json()) as ClipSummary).captionRevision).toBe(2);
      expect(await work()).toBe(1);
      const trimmed = (await detail(id)).publishing.clips.clips.find((c) => c.id === first.id)!;
      expect(trimmed).toMatchObject({ status: "ready", captionRevision: 2, ...window, framing: after.framing, cropX: after.cropX });
      expect(trimmed.captions.at(-1)!.endSeconds).toBeLessThanOrEqual(30);
      const trimmedFile = await probe(storage.pathFor(decodeURIComponent(trimmed.url!.slice(7))));
      expect(trimmedFile.durationSeconds).toBeCloseTo(30, 0);

      // ── Criterion 5: YouTube ──
      const connect = await call(`/api/youtube/connect?churchId=${church!.id}&returnTo=${encodeURIComponent(`/sermons/${id}`)}`);
      expect(connect.status).toBe(302);
      const consent = new URL(connect.headers.get("location")!);
      expect(consent.searchParams.get("access_type")).toBe("offline");
      expect(consent.searchParams.get("scope")).toContain("youtube.upload");
      const state = consent.searchParams.get("state")!;
      expect((await call(`/api/youtube/callback?code=good-code&state=${encodeURIComponent(state)}x`)).status).toBe(400); // tampered
      const cb = await call(`/api/youtube/callback?code=good-code&state=${encodeURIComponent(state)}`);
      expect(cb.headers.get("location")).toBe(`/sermons/${id}?youtube=connected`);
      d = await detail(id);
      expect(d.publishing.youtube.channel).toEqual({ id: "UC-vertical-test", title: "Vertical Church (test)" });
      // Connecting uploads nothing.
      expect(google.calls.filter((c) => c.path.startsWith("/upload"))).toHaveLength(0);

      // `<` and `>` are stripped: YouTube rejects them with invalidTitle.
      const pub = { editRevision: d.editRevision, title: "Who is Like the Lord? <Micah 7>", description: "Micah 7" };
      expect((await send("POST", `/api/sermons/${id}/youtube`, pub)).status).toBe(202);
      expect((await send("POST", `/api/sermons/${id}/youtube`, pub)).status).toBe(200); // double click: same job
      await work();
      d = await detail(id);
      expect(d.publishing.youtube.video).toEqual({ id: "vid-123", url: "https://www.youtube.com/watch?v=vid-123", title: "Who is Like the Lord? Micah 7", privacy: "private" });
      const starts = google.calls.filter((c) => c.method === "POST" && c.path.startsWith("/upload"));
      expect(starts).toHaveLength(1); // one video, though the upload was interrupted and resumed
      expect(starts[0]!.body).toMatchObject({ snippet: { title: "Who is Like the Lord? Micah 7", description: "Micah 7" }, status: { privacyStatus: "private" } });
      expect(google.received()).toBe(Bun.file(storage.pathFor(decodeURIComponent(d.masterUrl!.slice(7)))).size);
      expect(google.chunks()).toBeGreaterThan(2); // sent in chunks, so the page shows progress
      // The 401 mid-upload forced a refresh instead of resending the rejected token.
      expect(google.calls.filter((c) => c.path === "/token" && (c.body as Record<string, string>).grant_type === "refresh_token")).toHaveLength(1);
      const ytJob = await db.select().from(processingJobs).where(eq(processingJobs.kind, "youtube_upload"));
      expect(ytJob[0]!.attempts).toBe(1); // resumed inside one attempt
      // Clicking again after it finished does not upload again.
      await send("POST", `/api/sermons/${id}/youtube`, pub);
      await work();
      expect(google.calls.filter((c) => c.method === "POST" && c.path.startsWith("/upload"))).toHaveLength(1);
      const [conn] = await db.select().from(youtubeConnections).where(eq(youtubeConnections.churchId, church!.id));
      expect(conn!.refreshToken).toBe("rt-1");

      // ── Criterion 6: podcast ──
      expect((await send("POST", `/api/sermons/${id}/podcast`, { editRevision: d.editRevision })).status).toBe(202);
      expect(await work()).toBe(1);
      d = await detail(id);
      expect(d.publishing.podcast.episode).toMatchObject({ title: "Who is Like the Lord?" });
      const feed = await call("/podcast/vertical-test/feed.xml");
      expect(feed.headers.get("content-type")).toContain("application/rss+xml");
      const xml = await feed.text();
      expect(feedProblems(xml)).toEqual([]);
      expect(xml).toContain("<title>Who is Like the Lord?</title>");
      expect(xml).toContain(`<guid isPermaLink="false">${id}</guid>`);
      // Feed, enclosure and cover are fetched from the public listener: the only thing a tunnel exposes.
      const publicApp = createPublicApp({ db, storage, podcast: { publicBaseUrl: BASE, ownerEmail: "media@example.org" } });
      const pubXml = await (await publicApp(new Request(`${BASE}/podcast/vertical-test/feed.xml`))).text();
      expect(feedProblems(pubXml)).toEqual([]);
      const enclosure = /<enclosure url="([^"]+)" length="(\d+)"/.exec(pubXml)!;
      expect(enclosure[1]).toBe(`${BASE}/podcast/vertical-test/episodes/${id}-r${d.editRevision}.mp3`); // no storage paths
      const mp3 = await publicApp(new Request(enclosure[1]!, { headers: { range: "bytes=0-1023" } }));
      expect(mp3.status).toBe(206);
      expect(mp3.headers.get("content-type")).toBe("audio/mpeg");
      expect(mp3.headers.get("content-range")).toBe(`bytes 0-1023/${enclosure[2]}`);
      const cover = /<itunes:image href="([^"]+)"/.exec(pubXml)![1]!;
      expect(cover).toBe(`${BASE}/podcast/vertical-test/cover.jpg`);
      const coverRes = await publicApp(new Request(cover));
      expect(coverRes.headers.get("content-type")).toBe("image/jpeg");
      const coverPath = join(mediaDir, "cover-check.jpg");
      await Bun.write(coverPath, await coverRes.arrayBuffer());
      expect((await probe(coverPath)).video).toMatchObject({ width: 3000, height: 3000 });
      // Everything else is 404 on the public listener: the API, media (the unpublished master), other sermons.
      const master = d.masterUrl!;
      for (const path of [
        "/api/sermons",
        "/api/churches",
        `/api/sermons/${id}`,
        "/health",
        master,
        `/media/${decodeURIComponent(enclosure[1]!).split("/").at(-1)}`,
        `/podcast/vertical-test/episodes/${id}-r${d.editRevision + 1}.mp3`,
        `/podcast/vertical-test/episodes/${crypto.randomUUID()}-r1.mp3`,
        "/podcast/vertical-test/../../media/x",
      ]) {
        expect([path, (await publicApp(new Request(`${BASE}${path}`))).status]).toEqual([path, 404]);
      }
      for (const method of ["POST", "PUT", "DELETE"]) {
        expect((await publicApp(new Request(`${BASE}/podcast/vertical-test/feed.xml`, { method }))).status).toBe(404);
      }
      // Re-publishing the same edit keeps one episode with the same pubDate.
      const pubDate = /<pubDate>([^<]+)<\/pubDate>/.exec(xml)![1];
      await send("POST", `/api/sermons/${id}/podcast`, { editRevision: d.editRevision });
      await work();
      const xml2 = await (await call("/podcast/vertical-test/feed.xml")).text();
      expect(xml2.match(/<item>/g)).toHaveLength(1);
      expect(/<pubDate>([^<]+)<\/pubDate>/.exec(xml2)![1]).toBe(pubDate);

      const kinds = (await db.select({ kind: processingJobs.kind }).from(processingJobs).where(eq(processingJobs.sermonId, id))).map((j) => j.kind);
      expect(kinds.filter((k) => k === "youtube_upload")).toHaveLength(1);
      expect(kinds.filter((k) => k === "podcast_publish")).toHaveLength(1);

      // Renaming the show keeps the old feed and episode URLs working: a 301 to the new slug.
      await db.update(churches).set({ name: "Vertical Renamed", slug: "vertical-renamed", formerSlugs: ["vertical-test"] }).where(eq(churches.id, church!.id));
      for (const path of ["feed.xml", `episodes/${id}-r${d.editRevision}.mp3`]) {
        const moved = await publicApp(new Request(`${BASE}/podcast/vertical-test/${path}`));
        expect([moved.status, moved.headers.get("location")]).toEqual([301, `${BASE}/podcast/vertical-renamed/${path}`]);
      }
      expect((await publicApp(new Request(`${BASE}/podcast/vertical-renamed/feed.xml`))).status).toBe(200);
      expect((await publicApp(new Request(`${BASE}/podcast/never-existed/feed.xml`))).status).toBe(404);
      // The cover shows the church's name, so the renamed show gets a new one.
      const renamedCover = new Uint8Array(await (await publicApp(new Request(`${BASE}/podcast/vertical-renamed/cover.jpg`))).arrayBuffer());
      expect(renamedCover.length).toBeGreaterThan(0);
      expect(Buffer.compare(renamedCover, new Uint8Array(await Bun.file(coverPath).arrayBuffer()))).not.toBe(0);
    },
    240_000,
  );

  test("without speech-to-text, Make clips refuses plainly instead of making captionless clips", async () => {
    const plain = createApp({ db, storage, publicBaseUrl: BASE, version: "test", youtube: null, transcriber: async () => null });
    const [church] = await db.insert(churches).values({ name: "No STT", slug: "no-stt" }).returning();
    const [s] = await db.execute<{ id: string }>(
      // A ready sermon row is enough: the route refuses before any media is touched.
      (await import("drizzle-orm")).sql`INSERT INTO sermons (church_id, title, status, edit_revision, master_storage_key) VALUES (${church!.id}, 'x', 'ready', 1, 'm.mp4') RETURNING id`,
    );
    const res = await plain(new Request(`${BASE}/api/sermons/${s!.id}/clips`, { method: "POST", body: JSON.stringify({ editRevision: 1 }) }));
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain("speech-to-text");
    const d = (await (await plain(new Request(`${BASE}/api/sermons/${s!.id}`))).json()) as SermonDetail;
    expect(d.publishing.clips.transcriber).toBeNull();
    expect(d.publishing.youtube).toMatchObject({ configured: false, redirectUri: null });
  });
});

async function run(cmd: string[]): Promise<Uint8Array> {
  const p = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe" });
  const out = new Uint8Array(await new Response(p.stdout).arrayBuffer());
  if ((await p.exited) !== 0) throw new Error(await new Response(p.stderr).text());
  return out;
}
