/**
 * Slice 1 part 2 end to end, through the public HTTP routes and the real worker, on a throwaway Postgres and a
 * temp media folder: Make clips (criteria 7, 8), Publish to YouTube against a local fake of Google (criterion 5),
 * Publish to podcast and its feed (criterion 6). Media is synthetic (ffmpeg lavfi), so the transcriber is a
 * stand-in that "hears" known sentences at known times; the real whisper.cpp run is in the PR's proof.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { aiUsage, bumpers, churches, churchSettings, clips, processingJobs, sermons, youtubeConnections } from "@studio/db";
import { createTestDatabase } from "@studio/db/testing";
import { REGIONS } from "@studio/captions";
import type { AiUsageSummary, ChurchDetail, ClipSummary, ConnectionsResponse, DeleteChurchResult, SermonDetail, TranscriptResponse, WaveformResponse } from "@studio/shared";
import { eq, inArray } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { access, mkdtemp, readdir, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app.ts";
import { createPublicApp } from "../src/public.ts";
import { CLIP_COPY_SYSTEM, YOUTUBE_COPY_SYSTEM } from "../src/ai/copy.ts";
import type { AiBackend } from "../src/ai/model.ts";
import { JUDGE_RUBRIC } from "../src/clips/judge.ts";
import type { Transcriber, TranscriptSegment } from "../src/edit/transcriber.ts";
import { handlers } from "../src/jobs/handlers/index.ts";
import type { JobHandlers } from "../src/jobs/types.ts";
import { runOnce } from "../src/jobs/worker.ts";
import { probe } from "../src/media/ffmpeg.ts";
import { createLocalStorage, sermonKey } from "../src/media/storage.ts";
import type { YouTubeApi } from "../src/youtube/google.ts";
import { tokenVault } from "../src/youtube/token-vault.ts";
import { makeBumpers, makeService, serviceLayout } from "./fixtures.ts";
import { feedProblems } from "./podcast-feed-rules.ts";

const tdb = await createTestDatabase();
const hasFfmpeg = Bun.which("ffmpeg") !== null && Bun.which("ffprobe") !== null;
const mediaDir = await mkdtemp(join(tmpdir(), "studio-publish-"));

/**
 * A fake of the Google endpoints Studio calls, recording every request. Each upload session keeps its own byte
 * count; the first is `abc` (the sermon, video `vid-123`), later ones are `s2`, `s3`… (video `vid-s2`…).
 * The authorization code `no-channel-code` signs in an account that has no YouTube channel: its tokens start
 * `at-nochannel`, and videos.insert answers them 401 `youtubeSignupRequired`, as YouTube does.
 * The channels endpoint answers 403 insufficientPermissions: Studio no longer has youtube.readonly.
 */
/** An unsigned ID token: Studio reads only the payload of the one Google's token endpoint hands it. */
const idToken = (claims: object) => ["e30", Buffer.from(JSON.stringify(claims)).toString("base64url"), "sig"].join(".");

function fakeGoogle() {
  const calls: { method: string; path: string; body?: unknown; headers: Record<string, string> }[] = [];
  const sessions = new Map<string, number>();
  /** videos.insert calls refused because the account has no channel (kept apart, so `calls` counts real uploads). */
  const refusedInserts: unknown[] = [];
  /** thumbnails.set calls; `refuseThumbnails` answers 403 like a channel that isn't verified for custom thumbnails. */
  const thumbnails: { videoId: string | null; contentType: string | null; bytes: number }[] = [];
  const control = { refuseThumbnails: false };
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
        const code = form.get("code");
        if (form.get("grant_type") === "authorization_code" && code !== "good-code" && code !== "no-channel-code") return Response.json({ error: "invalid_grant" }, { status: 400 });
        const noChannel = code === "no-channel-code" || form.get("refresh_token") === "rt-nochannel";
        const accessToken = `${noChannel ? "at-nochannel" : "at"}-${calls.length}`;
        const signIn = form.get("grant_type") === "authorization_code";
        const email = noChannel ? "no-channel@example.test" : "media@vertical.example";
        return Response.json({
          access_token: accessToken,
          expires_in: 3600,
          ...(signIn ? { refresh_token: noChannel ? "rt-nochannel" : "rt-1", id_token: idToken({ sub: noChannel ? "2" : "1", email, email_verified: true }) } : {}),
          scope: "openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/youtube.upload",
        });
      }
      if (url.pathname === "/upload/youtube/v3/thumbnails/set" && req.method === "POST") {
        const bytes = (await req.arrayBuffer()).byteLength;
        calls.push({ method: "POST", path: url.pathname, headers });
        if (control.refuseThumbnails) {
          return Response.json({ error: { message: "The authenticated user doesn't have permissions to upload and set custom video thumbnails.", errors: [{ reason: "forbidden" }] } }, { status: 403 });
        }
        thumbnails.push({ videoId: url.searchParams.get("videoId"), contentType: req.headers.get("content-type"), bytes });
        return Response.json({ items: [{ default: { url: "https://i.ytimg.com/x.jpg" } }] });
      }
      if (url.pathname === "/revoke") {
        calls.push({ method: "POST", path: "/revoke", body: Object.fromEntries(new URLSearchParams(await req.text())), headers });
        return new Response(null, { status: 200 });
      }
      if (url.pathname.startsWith("/youtube/v3/")) {
        calls.push({ method: req.method, path: url.pathname + url.search, headers });
        return Response.json({ error: { message: "Request had insufficient authentication scopes.", errors: [{ reason: "insufficientPermissions" }] } }, { status: 403 });
      }
      if (url.pathname === "/upload/youtube/v3/videos" && req.method === "POST") {
        const body = await req.json();
        if (headers.authorization?.startsWith("Bearer at-nochannel")) {
          refusedInserts.push(body);
          return Response.json(
            { error: { code: 401, message: "Unauthorized", errors: [{ domain: "youtube.header", reason: "youtubeSignupRequired", message: "Unauthorized", location: "Authorization", locationType: "header" }] } },
            { status: 401 },
          );
        }
        calls.push({ method: "POST", path: url.pathname + url.search, body, headers });
        const name = sessions.size === 0 ? "abc" : `s${sessions.size + 1}`;
        sessions.set(name, 0);
        return new Response(null, { status: 200, headers: { location: `${server.url}session/${name}` } });
      }
      const session = /^\/session\/(\w+)$/.exec(url.pathname)?.[1];
      if (session && sessions.has(session) && req.method === "PUT") {
        const range = req.headers.get("content-range") ?? "";
        const bytes = (await req.arrayBuffer()).byteLength;
        calls.push({ method: "PUT", path: url.pathname, headers });
        let received = sessions.get(session)!;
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
          sessions.set(session, received);
          rejectToken = headers.authorization!;
          return kept();
        }
        received += bytes;
        sessions.set(session, received);
        if (received < Number(m[3])) return kept();
        return Response.json(
          { id: session === "abc" ? "vid-123" : `vid-${session}`, snippet: { channelId: "UC-vertical-test", channelTitle: "Vertical Church (test)" }, status: { privacyStatus: "private" } },
          { status: 201 },
        );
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
    uploadUrl: `${server.url}upload/youtube/v3/videos`,
    revokeUrl: `${server.url}revoke`,
    thumbnailUrl: `${server.url}upload/youtube/v3/thumbnails/set`,
    chunkBytes: 256 * 1024,
    vault: tokenVault(randomBytes(32)),
  };
  return { api, calls, refusedInserts, thumbnails, control, received: (session = "abc") => sessions.get(session) ?? 0, chunks: () => chunks, stop: () => server.stop(true) };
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
      if (system === YOUTUBE_COPY_SYSTEM) {
        expect(prompt).toContain("What does God want from you?"); // the edit's transcript
        return {
          title: "Who Is Like the Lord? | Micah 7",
          summary: [
            "What does God want from you? This week we hear that He has already told us what is good, and it is not a bigger offering.",
            "It is to do justice, to love mercy, and to walk humbly with Him. We look at the first point of the passage and what it asks of us.",
            "And we hear the promise underneath it all: you were never meant to carry this alone.",
          ],
          takeaway: "Take one step of mercy this week, knowing God walks it with you.",
          scripture: [], // the synthetic sermon cites none
          chapters: [{ startSentence: 0, label: "Welcome" }, { startSentence: 10, label: "What God wants" }, { startSentence: 20, label: "Not alone" }],
        };
      }
      expect(system).toBe(CLIP_COPY_SYSTEM);
      const ids = [...prompt.matchAll(/<clip id="([^"]+)"/g)].map((m) => m[1]!);
      return {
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
  const exists = (key: string) => access(storage.pathFor(key)).then(() => true, () => false);
  const detail = async (id: string) => (await (await call(`/api/sermons/${id}`)).json()) as SermonDetail;
  const work = async () => {
    let n = 0;
    while (await runOnce(db, storage, handlers, "test-worker", { youtube: google.api, transcriber, aligner: async () => null, ai: async () => fakeModel() })) n++;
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
      expect(await work()).toBe(2); // the edit, then the YouTube copy it queues
      let d = await detail(id);
      expect(d.status).toBe("ready");

      // BUG-take-god-seriously: the YouTube title and description are written from the transcript after the edit,
      // without Make clips (before, only Make clips wrote them, so the form showed just the title and date).
      const description =
        /^What does God want from you\? This week .*\n\nIt is to do justice.*\n\nAnd we hear .*\n\nTake one step of mercy this week, knowing God walks it with you\.\n\nChapters\n0:00 Welcome\n\d+:\d\d What God wants\n\d+:\d\d Not alone\n\nWho is Like the Lord\? · Vertical Test Church$/;
      expect(d.publishing.youtube.suggestion).toEqual({ title: "Who Is Like the Lord? | Micah 7", description: expect.stringMatching(description), by: "test model" });
      expect(d.publishing.youtube.copyJob).toMatchObject({ kind: "youtube_copy", status: "succeeded" });
      expect(d.publishing.youtube.copyJob!.steps.find((s) => s.key === "write_copy")).toMatchObject({ status: "done", detail: "Written by AI, test model" });
      // Rewrite with AI (e.g. a sermon whose suggestion is the old one-paragraph kind): the same job runs again and
      // writes, though this edit already has a suggestion; a double click joins it.
      expect((await send("POST", `/api/sermons/${id}/youtube/copy`, { editRevision: d.editRevision })).status).toBe(202);
      expect((await send("POST", `/api/sermons/${id}/youtube/copy`, { editRevision: d.editRevision })).status).toBe(200);
      expect(await work()).toBe(1);
      const rewritten = (await detail(id)).publishing.youtube;
      expect(rewritten.copyJob!.steps.map((s) => s.status)).toEqual(["done", "done"]);
      expect(rewritten.suggestion).toEqual(d.publishing.youtube.suggestion);

      // Nothing publishes on its own: no Google call, no publish job, no episode.
      expect(google.calls).toHaveLength(0);
      expect(d.publishing.youtube).toMatchObject({ configured: true, account: null, video: null, job: null });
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
      // steps say so. The YouTube suggestion is untouched: nothing was published.
      expect(clips.map((c) => [c.title, c.reason, c.socialCaption])).toEqual(
        [1, 2, 3].map((n) => [`Post title ${n}`, `Judge reason ${n}.`, `Caption ${n}.\n\n#faith #Micah #church`]),
      );
      const steps = d.publishing.clips.job!.steps;
      expect(steps.find((s) => s.key === "pick_moments")?.detail).toMatch(/^3 clips, .*\. Chosen by AI judge, test model$/);
      expect(steps.find((s) => s.key === "write_copy")).toMatchObject({ status: "done", detail: "Written by AI, test model" });
      // Every AI call was recorded under this sermon, through the one wrapper, with what the backend reported.
      const usage = await db.select().from(aiUsage).where(eq(aiUsage.sermonId, id));
      expect(usage.map((u) => u.feature).sort()).toEqual(["clip_judge", "publishing_copy", "youtube_copy", "youtube_copy"]);
      for (const u of usage) {
        expect(u).toMatchObject({ backend: "test model", model: "test-model-1", inputTokens: 1000, outputTokens: 200, cacheReadTokens: 50, cacheCreationTokens: 10, costUsd: 0.0125, ok: true, error: null });
        expect(u.durationMs).toBeGreaterThanOrEqual(0);
      }
      const shown = (await (await call(`/api/ai-usage?sermonId=${id}`)).json()) as AiUsageSummary;
      expect(shown.sermon).toMatchObject({ calls: 4, failedCalls: 0, inputTokens: 4000, outputTokens: 800 });
      expect(shown.sermon!.costUsd).toBeCloseTo(0.05, 6);
      expect(shown.sermon!.byFeature.map((f) => f.feature).sort()).toEqual(["clip_judge", "publishing_copy", "youtube_copy"]);
      expect(shown.all.costUsd).toBeGreaterThanOrEqual(0.025);
      expect(d.publishing.youtube.suggestion).toMatchObject({ title: "Who Is Like the Lord? | Micah 7", description: expect.stringMatching(description) });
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
        expect(file.durationSeconds).toBeLessThanOrEqual(180.5);
      }
      // Captions are burned in (the default renderer, Remotion, Captions only): mid-caption, the caption region has white
      // letter pixels (testsrc has none there).
      const first = clips[0]!;
      const at = (first.captions[0]!.startSeconds + first.captions[0]!.endSeconds) / 2;
      const cap = REGIONS.captions;
      const strip = await run([
        "ffmpeg", "-v", "error", "-ss", at.toFixed(2), "-i", storage.pathFor(decodeURIComponent(first.url!.slice(7))),
        "-frames:v", "1", "-vf", `crop=${cap.right - cap.left}:${cap.bottom - cap.top}:${cap.left}:${cap.top},format=gray`, "-f", "rawvideo", "-",
      ]);
      expect(strip.filter((v) => v > 240).length).toBeGreaterThan(500); // white caption letters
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
      expect(after.captions[0]!.text).toBe("Micah says"); // stored as typed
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

      // A clip can't go to YouTube before the channel is connected.
      const early = await send("POST", `/api/clips/${trimmed.id}/youtube`, { captionRevision: 2, title: "x", description: "" });
      expect([early.status, ((await early.json()) as { error: string }).error]).toEqual([409, "Connect the church's YouTube channel first."]);

      // ── Criterion 5: YouTube ──
      // Upload-only: Google is asked for youtube.upload plus basic sign-in, nothing that reads YouTube.
      const connectAt = async (returnTo: string) => {
        const res = await call(`/api/youtube/connect?churchId=${church!.id}&returnTo=${encodeURIComponent(returnTo)}`);
        expect(res.status).toBe(302);
        return new URL(res.headers.get("location")!);
      };
      const consent = await connectAt(`/sermons/${id}`);
      expect(consent.searchParams.get("access_type")).toBe("offline");
      expect(consent.searchParams.get("scope")).toBe("openid email https://www.googleapis.com/auth/youtube.upload");
      expect(consent.searchParams.has("include_granted_scopes")).toBe(false); // an older grant's youtube.readonly isn't folded back in
      const state = consent.searchParams.get("state")!;

      // AC:SCOPE-4 An account with no channel connects (nothing reads the channel), shows its email, and its first
      // post fails with Claire's exact sentence, at once (no retries, no token refresh), leaving the edit as it was.
      const noChannelState = encodeURIComponent((await connectAt(`/sermons/${id}`)).searchParams.get("state")!);
      expect((await call(`/api/youtube/callback?code=no-channel-code&state=${noChannelState}`)).headers.get("location")).toBe(`/sermons/${id}?youtube=connected`);
      expect((await detail(id)).publishing.youtube.account).toEqual({ email: "no-channel@example.test", channel: null, confirmPublicPost: true });
      const [sermonBefore] = await db.select().from(sermons).where(eq(sermons.id, id));
      const refreshesBefore = google.calls.filter((c) => c.path === "/token" && (c.body as Record<string, string>).grant_type === "refresh_token").length;
      const firstTry = { editRevision: d.editRevision, title: "First try", description: "" };
      expect((await send("POST", `/api/sermons/${id}/youtube`, firstTry)).status).toBe(202);
      await work();
      d = await detail(id);
      expect(d.publishing.youtube.job).toMatchObject({ status: "failed", lastError: "This Google account doesn't have a YouTube channel. Disconnect and connect the church's channel account." });
      expect(google.refusedInserts).toHaveLength(1);
      const [refusedJob] = await db.select().from(processingJobs).where(eq(processingJobs.kind, "youtube_upload"));
      expect(refusedJob!.attempts).toBe(1);
      expect(google.calls.filter((c) => c.path === "/token" && (c.body as Record<string, string>).grant_type === "refresh_token")).toHaveLength(refreshesBefore);
      const [sermonAfter] = await db.select().from(sermons).where(eq(sermons.id, id));
      const editOf = (r: typeof sermonBefore) => ({ status: r!.status, editRevision: r!.editRevision, masterStorageKey: r!.masterStorageKey, youtubeVideoId: r!.youtubeVideoId, youtubeUploadUri: r!.youtubeUploadUri });
      expect(editOf(sermonAfter)).toEqual(editOf(sermonBefore));
      expect(sermonAfter!.status).toBe("ready");
      expect(await Bun.file(storage.pathFor(sermonAfter!.masterStorageKey!)).exists()).toBe(true);
      expect(d.publishing.youtube.account).toEqual({ email: "no-channel@example.test", channel: null, confirmPublicPost: true }); // no channel to name

      // A changed link records nothing (it can't be trusted to name the church) and lands on Connections.
      const tampered = await call(`/api/youtube/callback?code=good-code&state=${encodeURIComponent(state)}x`);
      expect([tampered.status, tampered.headers.get("location")]).toEqual([302, "/settings/connections?youtube=expired"]);
      // AC:SCOPE-2 Reconnect with the church's channel account: connected, with that account's email and no channel name yet.
      const cb = await call(`/api/youtube/callback?code=good-code&state=${encodeURIComponent(state)}`);
      expect(cb.headers.get("location")).toBe(`/sermons/${id}?youtube=connected`);
      d = await detail(id);
      expect(d.publishing.youtube.account).toEqual({ email: "media@vertical.example", channel: null, confirmPublicPost: true });
      // Connecting uploads nothing and reads nothing from YouTube.
      expect(google.calls.filter((c) => c.path.startsWith("/upload/youtube/v3/videos"))).toHaveLength(0);
      expect(google.calls.filter((c) => c.path.startsWith("/youtube/v3/"))).toHaveLength(0);

      // `<` and `>` are stripped: YouTube rejects them with invalidTitle.
      // ── Thumbnail: an upload is checked against YouTube's rules; a picked frame renders 1280×720 under 2 MB ──
      const image = async (size: string, ext: "png" | "jpg") => {
        const path = join(mediaDir, `thumb-${size}.${ext}`);
        await run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", `testsrc2=s=${size}`, "-frames:v", "1", path]);
        return Bun.file(path);
      };
      const putThumb = (body: Blob, type: string) => call(`/api/sermons/${id}/thumbnail`, { method: "PUT", body, headers: { "content-type": type } });
      const refused = async (res: Response) => [res.status, ((await res.json()) as { error: string }).error];
      expect(await refused(await putThumb(await image("800x600", "png"), "image/png"))).toEqual([422, "The image is 800×600. YouTube thumbnails are 16:9, like 1280×720."]);
      expect(await refused(await putThumb(await image("480x270", "jpg"), "image/jpeg"))).toEqual([422, "The image is 480×270. YouTube needs at least 640 px wide; 1280×720 is best."]);
      expect(await refused(await putThumb(new Blob([new Uint8Array(2 * 1024 * 1024 + 1)]), "image/png"))).toEqual([413, "The image is over 2 MB. YouTube takes thumbnails up to 2 MB."]);
      expect(await refused(await putThumb(new Blob([new Uint8Array(10)]), "image/gif"))).toEqual([415, "Use a JPG or PNG image."]);
      // AC:THUMB-CAP (#16) A body with no content-length is read only up to the cap: 3 MB that never ends is refused
      // at 2 MB, not waited on and held in memory until it ends.
      let sent = 0;
      const endless = new ReadableStream<Uint8Array>({
        async pull(c) {
          if (sent >= 3 * 1024 * 1024) return new Promise<void>(() => {}); // stays open, never ends
          c.enqueue(new Uint8Array(64 * 1024));
          sent += 64 * 1024;
        },
      });
      const capped = await Promise.race([
        call(`/api/sermons/${id}/thumbnail`, { method: "PUT", body: endless, headers: { "content-type": "image/png" } }),
        Bun.sleep(10_000).then(() => Response.json({ error: "still reading after 10 s" }, { status: 504 })),
      ]);
      expect(await refused(capped)).toEqual([413, "The image is over 2 MB. YouTube takes thumbnails up to 2 MB."]);
      const uploaded = await putThumb(await image("1280x720", "png"), "image/png");
      expect(uploaded.status).toBe(200);
      expect(((await uploaded.json()) as { thumbnail: { frameSeconds: number | null } }).thumbnail.frameSeconds).toBeNull();
      const framed = await send("POST", `/api/sermons/${id}/thumbnail/frame`, { editRevision: d.editRevision, atSeconds: 20 });
      const frame = ((await framed.json()) as { thumbnail: { url: string; frameSeconds: number } }).thumbnail;
      expect(frame.frameSeconds).toBe(20);
      let framePath = storage.pathFor(decodeURIComponent(frame.url.slice("/media/".length)));
      expect((await probe(framePath)).video).toMatchObject({ width: 1280, height: 720 });
      expect(Bun.file(framePath).size).toBeLessThan(2 * 1024 * 1024);
      expect(((await detail(id)).publishing.youtube.thumbnail)).toEqual(frame); // the upload it replaced is gone
      expect(google.thumbnails).toHaveLength(0); // nothing goes to YouTube until Post

      // The channel can't use custom thumbnails yet: the video still publishes, and the page says why.
      google.control.refuseThumbnails = true;
      const pub = { editRevision: d.editRevision, title: "Who is Like the Lord? <Micah 7>", description: "Micah 7" };
      expect((await send("POST", `/api/sermons/${id}/youtube`, pub)).status).toBe(202);
      expect((await send("POST", `/api/sermons/${id}/youtube`, pub)).status).toBe(200); // double click: same job
      // AC:THUMB-LATE (#14) Another frame picked after Post, before the job runs: the job sends that one, though the
      // file chosen at the click is deleted.
      const later = ((await (await send("POST", `/api/sermons/${id}/thumbnail/frame`, { editRevision: d.editRevision, atSeconds: 25 })).json()) as { thumbnail: { url: string } }).thumbnail;
      expect(await Bun.file(framePath).exists()).toBe(false); // the click's file is gone
      framePath = storage.pathFor(decodeURIComponent(later.url.slice("/media/".length)));
      await work();
      d = await detail(id);
      expect(d.publishing.youtube.video).toEqual({ id: "vid-123", url: "https://www.youtube.com/watch?v=vid-123", title: "Who is Like the Lord? Micah 7", visibility: "private", publishAt: null, channel: { title: "Vertical Church (test)", url: "https://www.youtube.com/channel/UC-vertical-test" } });
      const starts = google.calls.filter((c) => c.method === "POST" && c.path.startsWith("/upload/youtube/v3/videos"));
      expect(starts).toHaveLength(1); // one video, though the upload was interrupted and resumed
      // AC:SCOPE-3 The first post named the channel, from YouTube's answer to the upload.
      expect(d.publishing.youtube.account).toEqual({ email: "media@vertical.example", channel: { id: "UC-vertical-test", title: "Vertical Church (test)", url: "https://www.youtube.com/channel/UC-vertical-test" }, confirmPublicPost: false });
      // No visibility picked: Private.
      expect(starts[0]!.body).toMatchObject({ snippet: { title: "Who is Like the Lord? Micah 7", description: "Micah 7" }, status: { privacyStatus: "private" } });
      expect((starts[0]!.body as { status: object }).status).not.toHaveProperty("publishAt");
      expect(google.received()).toBe(Bun.file(storage.pathFor(decodeURIComponent(d.masterUrl!.slice(7)))).size);
      expect(google.chunks()).toBeGreaterThan(2); // sent in chunks, so the page shows progress
      // The 401 mid-upload forced a refresh instead of resending the rejected token.
      expect(google.calls.filter((c) => c.path === "/token" && (c.body as Record<string, string>).grant_type === "refresh_token")).toHaveLength(1);
      const ytJob = await db.select().from(processingJobs).where(eq(processingJobs.kind, "youtube_upload"));
      expect(ytJob[0]!.attempts).toBe(1); // resumed inside one attempt
      expect(ytJob[0]!.status).toBe("succeeded");
      expect(ytJob[0]!.steps.find((s) => s.key === "thumbnail")).toMatchObject({ status: "skipped", detail: "Not applied" });
      expect(d.publishing.youtube.thumbnailResult).toEqual({
        applied: false,
        error: "YouTube didn't take the thumbnail: this channel can't use custom thumbnails yet. Verify the channel at youtube.com/verify, then try again.",
      });
      // Once verified, Try again sends the thumbnail to the same video; the video is not uploaded again.
      google.control.refuseThumbnails = false;
      const retried = await call(`/api/sermons/${id}/youtube/thumbnail`, { method: "POST" });
      expect(await retried.json()).toEqual({ applied: true, error: null });
      expect(google.thumbnails).toEqual([{ videoId: "vid-123", contentType: "image/jpeg", bytes: Bun.file(framePath).size }]);
      expect((await detail(id)).publishing.youtube.thumbnailResult).toEqual({ applied: true, error: null });
      // Clicking again after it finished does not upload again.
      await send("POST", `/api/sermons/${id}/youtube`, pub);
      await work();
      expect(google.calls.filter((c) => c.method === "POST" && c.path.startsWith("/upload/youtube/v3/videos"))).toHaveLength(1);
      const [conn] = await db.select().from(youtubeConnections).where(eq(youtubeConnections.churchId, church!.id));
      expect(google.api.vault.open(conn!.refreshToken, church!.id, "refresh_token")).toBe("rt-1");

      // ── Connections 8: a clip's Post tab posts that render to YouTube as he chose (Unlisted here), with the edited title and description ──
      const clipPost = { captionRevision: 2, title: "Not alone <short>", description: "You were never meant to carry this alone. #grace", visibility: "unlisted" };
      expect((await send("POST", `/api/clips/${trimmed.id}/youtube`, { ...clipPost, captionRevision: 1 })).status).toBe(409); // an older render
      expect((await send("POST", `/api/clips/${trimmed.id}/youtube`, clipPost)).status).toBe(202);
      expect((await send("POST", `/api/clips/${trimmed.id}/youtube`, clipPost)).status).toBe(200); // double click: same job
      expect(await work()).toBe(1);
      const posted = (await detail(id)).publishing.clips.clips.find((c) => c.id === trimmed.id)!;
      expect(posted).toMatchObject({
        title: "Not alone short", // saved as the clip's post text too
        socialCaption: clipPost.description,
        youtube: { id: "vid-s2", url: "https://www.youtube.com/watch?v=vid-s2", title: "Not alone short", visibility: "unlisted", publishAt: null, channel: { title: "Vertical Church (test)", url: "https://www.youtube.com/channel/UC-vertical-test" } },
        youtubeJob: { kind: "clip_youtube_upload", status: "succeeded" },
      });
      const clipStart = google.calls.filter((c) => c.method === "POST" && c.path.startsWith("/upload/youtube/v3/videos")).at(-1)!;
      expect(clipStart.body).toMatchObject({ snippet: { title: "Not alone short", description: clipPost.description }, status: { privacyStatus: "unlisted" } });
      expect(google.received("s2")).toBe(Bun.file(storage.pathFor(decodeURIComponent(trimmed.url!.slice(7)))).size);
      // Posting the same render again does not upload again; the sermon's own video is untouched.
      await send("POST", `/api/clips/${trimmed.id}/youtube`, clipPost);
      await work();
      expect(google.calls.filter((c) => c.method === "POST" && c.path.startsWith("/upload/youtube/v3/videos"))).toHaveLength(2);
      expect((await detail(id)).publishing.youtube.video?.id).toBe("vid-123");

      // ── Publish on: another clip, scheduled. It goes up private with publishAt, and the page shows the time. ──
      const other = (await detail(id)).publishing.clips.clips.find((c) => c.id !== trimmed.id && c.status === "ready")!;
      const soon = { captionRevision: other.captionRevision, title: other.title, description: "", visibility: "public", publishAt: new Date(Date.now() + 60_000).toISOString() };
      const tooSoon = await send("POST", `/api/clips/${other.id}/youtube`, soon);
      expect([tooSoon.status, ((await tooSoon.json()) as { error: string }).error]).toEqual([422, "Pick a Publish on time at least 5 minutes from now."]);
      const publishAt = new Date(Date.now() + 3 * 86_400_000).toISOString(); // days away: no clock race
      expect((await send("POST", `/api/clips/${other.id}/youtube`, { ...soon, publishAt })).status).toBe(202);
      expect(await work()).toBe(1);
      const scheduled = (await detail(id)).publishing.clips.clips.find((c) => c.id === other.id)!;
      expect(scheduled.youtube).toMatchObject({ visibility: "private", publishAt });
      expect(google.calls.filter((c) => c.method === "POST" && c.path.startsWith("/upload/youtube/v3/videos")).at(-1)!.body).toMatchObject({ status: { privacyStatus: "private", publishAt } });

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
      expect(kinds.filter((k) => k === "clip_youtube_upload")).toHaveLength(2);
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

  test(
    "AC:DELETE-SERMON-1 AC:DELETE-SERMON-2 AC:DELETE-CHURCH-1 AC:DELETE-CHURCH-2 delete a sermon, then the church: rows and files gone, Google access revoked, YouTube videos left alone",
    async () => {
      const upload = async (path: string) => {
        const uploadId = crypto.randomUUID();
        expect((await call(`/api/uploads/${uploadId}?name=${path.split("/").at(-1)}`, { method: "PUT", body: Bun.file(path) })).status).toBe(201);
        return uploadId;
      };
      // The sermon the test above edited, clipped, captioned, thumbnailed and published everywhere.
      const [a] = await db.select().from(sermons).where(eq(sermons.title, "Who is Like the Lord?"));
      const churchId = a!.churchId;
      const sermonFolder = (id: string) => sermonKey(churchId, id, "").replace(/\/$/, "");
      const aClips = await db.select().from(clips).where(eq(clips.sermonId, a!.id));
      expect(aClips.length).toBeGreaterThan(0);
      for (const key of [a!.rawStorageKey!, a!.masterStorageKey!, a!.audioStorageKey!, a!.youtubeThumbnailKey!, `${sermonFolder(a!.id)}/work/words-r${a!.editRevision}.json`, ...aClips.map((c) => c.storageKey!)]) {
        expect(await exists(key)).toBe(true);
      }
      const aiCalls = (await db.select().from(aiUsage).where(eq(aiUsage.sermonId, a!.id))).length;
      expect(aiCalls).toBeGreaterThan(0);

      // A second sermon with an opening clip, deleted while its edit runs: the files the job writes after the
      // delete are removed too.
      const bumperFiles = await makeBumpers(await mkdtemp(join(mediaDir, "bumpers-")), { opening: 2, closing: 2 });
      const b = (await (await send("POST", "/api/sermons", { churchId, title: "Deleted mid-edit", rawUploadId: await upload(join(mediaDir, "service.mp4")), openingUploadId: await upload(bumperFiles.opening) })).json()) as { id: string };
      const [bRow] = await db.select().from(sermons).where(eq(sermons.id, b.id));
      const [bBumper] = await db.select().from(bumpers).where(eq(bumpers.id, bRow!.openingBumperId!));
      expect((await send("POST", `/api/sermons/${b.id}/edit`, { baseRevision: 0 })).status).toBe(202);
      const late = sermonKey(churchId, b.id, "master-r1.mp4");
      const deletesMidway: JobHandlers = {
        ...handlers,
        auto_edit: {
          run: async (_job, ctx) => {
            expect((await call(`/api/sermons/${b.id}`, { method: "DELETE" })).status).toBe(204);
            await ctx.storage.write(late, "written after the delete");
            return {};
          },
        },
      };
      expect(await runOnce(db, storage, deletesMidway, "test-worker")).toBe(true);
      expect(await db.select().from(sermons).where(eq(sermons.id, b.id))).toEqual([]);
      expect(await db.select().from(processingJobs).where(eq(processingJobs.sermonId, b.id))).toEqual([]);
      expect(await db.select().from(bumpers).where(eq(bumpers.id, bBumper!.id))).toEqual([]);
      for (const key of [bRow!.rawStorageKey!, bBumper!.storageKey, sermonFolder(b.id)]) expect(await exists(key)).toBe(false);

      // Delete the published sermon: recording, edit, audio, transcript, clips, thumbnail and jobs go. The AI cost
      // history stays, no longer tied to it. YouTube is not asked to delete anything.
      const googleCalls = google.calls.length;
      expect((await call(`/api/sermons/${a!.id}`, { method: "DELETE" })).status).toBe(204);
      expect((await call(`/api/sermons/${a!.id}`)).status).toBe(404);
      expect(await db.select().from(clips).where(eq(clips.sermonId, a!.id))).toEqual([]);
      expect(await db.select().from(processingJobs).where(eq(processingJobs.sermonId, a!.id))).toEqual([]);
      expect(await db.select().from(aiUsage).where(eq(aiUsage.sermonId, a!.id))).toEqual([]);
      expect(await exists(sermonFolder(a!.id))).toBe(false);
      expect(await exists(a!.rawStorageKey!.replace(/\/[^/]+$/, ""))).toBe(false);
      expect(google.calls.length).toBe(googleCalls);
      expect(await (await call("/podcast/vertical-renamed/feed.xml")).text()).not.toContain(a!.id);
      expect((await call(`/api/sermons/${a!.id}`, { method: "DELETE" })).status).toBe(204); // twice is fine

      // One more sermon, edited, with a closing clip; then delete the whole church.
      const c = (await (await send("POST", "/api/sermons", { churchId, title: "Last one", rawUploadId: await upload(join(mediaDir, "service.mp4")), closingUploadId: await upload(bumperFiles.closing) })).json()) as { id: string };
      await send("POST", `/api/sermons/${c.id}/edit`, { baseRevision: 0 });
      expect(await work()).toBe(2); // the edit and its YouTube copy
      const [cRow] = await db.select().from(sermons).where(eq(sermons.id, c.id));
      expect(await exists(cRow!.masterStorageKey!)).toBe(true);
      const [conn] = await db.select().from(youtubeConnections).where(eq(youtubeConnections.churchId, churchId));
      expect(conn).toBeDefined();
      expect((await (await call(`/api/churches/${churchId}`)).json()) as ChurchDetail).toEqual({
        id: churchId,
        name: "Vertical Renamed",
        slug: "vertical-renamed",
        holds: { sermons: 1, clips: 0, podcastEpisodes: 0, youtubeVideos: 0, youtubeChannel: "Vertical Church (test)" },
      });

      // The name must be typed: anything else deletes nothing.
      const wrong = await send("DELETE", `/api/churches/${churchId}`, { confirmName: "Vertical" });
      expect(wrong.status).toBe(422);
      expect(((await wrong.json()) as { error: string }).error).toBe("Type the church's name, Vertical Renamed, to delete it.");
      expect(await db.select().from(sermons).where(eq(sermons.id, c.id))).toHaveLength(1);

      const revokes = google.calls.filter((x) => x.path === "/revoke").length;
      const done = await send("DELETE", `/api/churches/${churchId}`, { confirmName: "  vertical renamed " });
      expect(done.status).toBe(200);
      expect((await done.json()) as DeleteChurchResult).toEqual({ youtube: "revoked" });
      expect(google.calls.filter((x) => x.path === "/revoke").map((x) => x.body).slice(revokes)).toEqual([{ token: google.api.vault.open(conn!.refreshToken, churchId, "refresh_token") }]);
      // Google gets the token itself, never the stored ciphertext (it would answer invalid_token, read as revoked).
      expect(conn!.refreshToken).toStartWith("v1:");
      expect(google.calls.filter((x) => x.method === "DELETE")).toEqual([]);

      expect(await db.select().from(churches).where(eq(churches.id, churchId))).toEqual([]);
      expect(await db.select().from(churchSettings).where(eq(churchSettings.churchId, churchId))).toEqual([]);
      expect(await db.select().from(youtubeConnections).where(eq(youtubeConnections.churchId, churchId))).toEqual([]);
      expect(await db.select().from(bumpers).where(eq(bumpers.churchId, churchId))).toEqual([]);
      expect(await db.select().from(sermons).where(eq(sermons.churchId, churchId))).toEqual([]);
      expect(await db.select().from(processingJobs).where(inArray(processingJobs.sermonId, [a!.id, b.id, c.id]))).toEqual([]);
      expect((await call(`/api/churches/${churchId}`)).status).toBe(404);
      expect((await call("/podcast/vertical-renamed/feed.xml")).status).toBe(404);
      // Nothing left on disk: no church folder, and no upload a sermon or clip no longer points at.
      expect(await exists(`churches/${churchId}`)).toBe(false);
      expect(await readdir(storage.pathFor("uploads"))).toEqual([]);
    },
    120_000,
  );

  test("AC:DELETE-CHURCH-3 when Google can't be reached, the church and its tokens are deleted anyway and the answer says so", async () => {
    const offline = createApp({ db, storage, publicBaseUrl: BASE, version: "test", youtube: { ...google.api, revokeUrl: "http://127.0.0.1:9/revoke" }, transcriber });
    const [church] = await db.insert(churches).values({ name: "Offline Church", slug: "offline-church" }).returning();
    await db.insert(youtubeConnections).values({ churchId: church!.id, channelId: "UC-x", channelTitle: "x", refreshToken: "rt-offline" });
    const res = await offline(new Request(`${BASE}/api/churches/${church!.id}`, { method: "DELETE", body: JSON.stringify({ confirmName: "Offline Church" }) }));
    expect((await res.json()) as DeleteChurchResult).toEqual({ youtube: "unreachable" });
    expect(await db.select().from(youtubeConnections).where(eq(youtubeConnections.churchId, church!.id))).toEqual([]);
    expect(await db.select().from(churches).where(eq(churches.id, church!.id))).toEqual([]);
  });

  test("AC:DELETE-CHURCH-4 (#23) a delete that fails leaves the YouTube connection working: Google is asked only once the rows are gone", async () => {
    const [church] = await db.insert(churches).values({ name: "Stuck Church", slug: "stuck-church" }).returning();
    const churchId = church!.id;
    await db.insert(youtubeConnections).values({ churchId, channelId: "UC-x", channelTitle: "x", refreshToken: google.api.vault.seal("rt-stuck", churchId, "refresh_token") });
    const { sql } = await import("drizzle-orm");
    await db.execute(sql`CREATE FUNCTION refuse_delete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'disk full'; END $$`);
    await db.execute(sql`CREATE TRIGGER refuse_delete BEFORE DELETE ON churches FOR EACH ROW WHEN (OLD.slug = 'stuck-church') EXECUTE FUNCTION refuse_delete()`);
    const revokes = google.calls.filter((c) => c.path === "/revoke").length;
    const del = () => send("DELETE", `/api/churches/${churchId}`, { confirmName: "Stuck Church" });
    try {
      expect((await del()).status).toBe(500);
      expect(google.calls.filter((c) => c.path === "/revoke").length).toBe(revokes); // access not taken back
      expect(await db.select({ id: youtubeConnections.churchId }).from(youtubeConnections).where(eq(youtubeConnections.churchId, churchId))).toHaveLength(1);
    } finally {
      await db.execute(sql`DROP TRIGGER refuse_delete ON churches`);
      await db.execute(sql`DROP FUNCTION refuse_delete`);
    }
    // Try again: deleted, then revoked.
    expect((await (await del()).json()) as DeleteChurchResult).toEqual({ youtube: "revoked" });
    expect(google.calls.filter((c) => c.path === "/revoke").map((c) => c.body).slice(revokes)).toEqual([{ token: "rt-stuck" }]);
  });

  test("AC:DELETE-CHURCH-5 (#23) delete church sweeps uploads no sermon points at; one other churches may still be using is kept", async () => {
    const [church] = await db.insert(churches).values({ name: "Sweep Church", slug: "sweep-church" }).returning();
    const [other] = await db.insert(churches).values({ name: "Other Church", slug: "other-church" }).returning();
    const stage = async (ageMs: number) => {
      const id = crypto.randomUUID();
      await storage.write(`uploads/${id}/original.mp4`, "x");
      const t = new Date(Date.now() - ageMs);
      await utimes(storage.pathFor(`uploads/${id}/original.mp4`), t, t);
      await utimes(storage.pathFor(`uploads/${id}`), t, t);
      return id;
    };
    const abandoned = await stage(2 * 60 * 60_000); // an upload never made into a sermon, 2 hours old
    const fresh = await stage(0); // maybe on its way to a sermon right now
    const used = await stage(2 * 60 * 60_000); // the other church's sermon recording
    await db.insert(sermons).values({ churchId: other!.id, title: "Kept", rawStorageKey: `uploads/${used}/original.mp4` });
    expect((await send("DELETE", `/api/churches/${church!.id}`, { confirmName: "Sweep Church" })).status).toBe(200);
    expect(await exists(`uploads/${abandoned}`)).toBe(false);
    expect(await exists(`uploads/${fresh}`)).toBe(true);
    expect(await exists(`uploads/${used}`)).toBe(true);
    await db.delete(churches).where(eq(churches.id, other!.id));
    await storage.removeTree(`uploads/${used}`);
    await storage.removeTree(`uploads/${fresh}`);
  });

  test("AC:CONN-1 AC:CONN-2 AC:CONN-3 AC:CONN-4 AC:CONN-5 AC:CONN-7 Connections: not set up, not connected, cancelled and failed attempts, connected, disconnected", async () => {
    const [church] = await db.insert(churches).values({ name: "Connections Church", slug: "connections-church" }).returning();
    const churchId = church!.id;
    const connections = async (a = app) => (await (await a(new Request(`${BASE}/api/churches/${churchId}/connections`))).json()) as ConnectionsResponse;
    const podcast = { feedUrl: `${BASE}/podcast/connections-church/feed.xml`, ownerEmailMissing: false, reachable: true };

    // Without Google sign-in credentials there is nothing to click: not set up, and connecting refuses.
    const unset = createApp({ db, storage, publicBaseUrl: BASE, version: "test", youtube: null, podcastOwnerEmail: "media@example.org", transcriber });
    expect(await connections(unset)).toEqual({ churchId, youtube: { status: "not_set_up" }, podcast });
    expect((await unset(new Request(`${BASE}/api/youtube/connect?churchId=${churchId}&returnTo=/settings/connections`))).status).toBe(409);

    expect((await connections()).youtube).toEqual({ status: "not_connected", problem: null });

    // Start from a clip's Post tab; the pastor cancels on Google's screen: back to that clip, and the reason is kept.
    const clipPage = "/sermons/00000000-0000-4000-8000-000000000001?clip=00000000-0000-4000-8000-000000000002&tab=post";
    const consent = async (returnTo: string) => {
      const res = await call(`/api/youtube/connect?churchId=${churchId}&returnTo=${encodeURIComponent(returnTo)}`);
      expect(res.status).toBe(302);
      return encodeURIComponent(new URL(res.headers.get("location")!).searchParams.get("state")!);
    };
    let back = await call(`/api/youtube/callback?error=access_denied&state=${await consent(clipPage)}`);
    expect(back.headers.get("location")).toBe(`${clipPage}&youtube=cancelled`);
    expect((await connections()).youtube).toEqual({ status: "not_connected", problem: "cancelled" });

    // Google refuses the code: failed.
    back = await call(`/api/youtube/callback?code=bad-code&state=${await consent("/settings/connections")}`);
    expect((await connections()).youtube).toEqual({ status: "not_connected", problem: "failed" });

    // Try again and finish: connected with the Google account's email (the channel is named by the first post),
    // and the old failure is gone.
    back = await call(`/api/youtube/callback?code=good-code&state=${await consent("/settings/connections")}`);
    expect(back.headers.get("location")).toBe("/settings/connections?youtube=connected");
    expect(await connections()).toEqual({ churchId, youtube: { status: "connected", email: "media@vertical.example", channel: null, confirmPublicPost: true }, podcast });
    const [stored] = await db.select().from(youtubeConnections).where(eq(youtubeConnections.churchId, churchId));
    expect(stored).toMatchObject({ googleEmail: "media@vertical.example", channelId: null, channelTitle: null });
    // AC:TOKENS-1 Stored encrypted, not as the token itself; the vault opens it back.
    expect(stored!.refreshToken).toStartWith("v1:");
    expect(stored!.refreshToken).not.toContain("rt-1");
    expect(google.api.vault.open(stored!.refreshToken, churchId, "refresh_token")).toBe("rt-1");

    // Disconnect: Google is asked to forget the token, the tokens are deleted, and it reads Not connected. Twice is fine.
    const revokes = google.calls.filter((c) => c.path === "/revoke").length;
    expect((await call(`/api/churches/${churchId}/youtube`, { method: "DELETE" })).status).toBe(204);
    expect((await call(`/api/churches/${churchId}/youtube`, { method: "DELETE" })).status).toBe(204);
    expect(google.calls.filter((c) => c.path === "/revoke").map((c) => c.body).slice(revokes)).toEqual([{ token: "rt-1" }]);
    expect(await db.select().from(youtubeConnections).where(eq(youtubeConnections.churchId, churchId))).toEqual([]);
    expect((await connections()).youtube).toEqual({ status: "not_connected", problem: null });
  });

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

  test("AC:YT-SCHEDULED-FIRST (#24) a scheduled first post asks nothing, and once it is uploaded the page names the channel, the go-live time and the link", async () => {
    const [church] = await db.insert(churches).values({ name: "Scheduled Church", slug: "scheduled-church" }).returning();
    const churchId = church!.id;
    const res = await call(`/api/youtube/connect?churchId=${churchId}&returnTo=/settings/connections`);
    const state = encodeURIComponent(new URL(res.headers.get("location")!).searchParams.get("state")!);
    await call(`/api/youtube/callback?code=good-code&state=${state}`);
    // A ready sermon with an edited file (any bytes: the fake Google only counts them).
    const masterStorageKey = sermonKey(churchId, crypto.randomUUID(), "master.mp4");
    await storage.write(masterStorageKey, new Uint8Array(300_000));
    const [s] = await db.insert(sermons).values({ churchId, title: "Advent 1", status: "ready", editRevision: 1, masterStorageKey }).returning();
    const goesLive = new Date(Date.now() + 2 * 86_400_000);
    goesLive.setUTCMilliseconds(0);
    // Scheduled: no confirm line (Claire, #32), though the channel is still unknown.
    const posted = await send("POST", `/api/sermons/${s!.id}/youtube`, { editRevision: 1, title: "Advent 1", visibility: "public", publishAt: goesLive.toISOString() });
    expect(posted.status).toBe(202);
    await work();
    const d = (await (await call(`/api/sermons/${s!.id}`)).json()) as SermonDetail;
    expect(d.publishing.youtube.job?.status).toBe("succeeded");
    expect(d.publishing.youtube.video).toMatchObject({
      visibility: "private",
      publishAt: goesLive.toISOString(),
      channel: { title: "Vertical Church (test)", url: "https://www.youtube.com/channel/UC-vertical-test" },
    });
    expect(d.publishing.youtube.video!.url).toStartWith("https://www.youtube.com/watch?v=vid-");
  });

  test("AC:YT-CONFIRM-1 AC:YT-CONFIRM-2 AC:YT-CHANNEL-LINK (#24) the first Public or Unlisted post on a connection whose channel is unknown asks once; the posted channel is shown with a link", async () => {
    const [church] = await db.insert(churches).values({ name: "Confirm Church", slug: "confirm-church" }).returning();
    const churchId = church!.id;
    const connect = async () => {
      const res = await call(`/api/youtube/connect?churchId=${churchId}&returnTo=/settings/connections`);
      const state = encodeURIComponent(new URL(res.headers.get("location")!).searchParams.get("state")!);
      expect((await call(`/api/youtube/callback?code=good-code&state=${state}`)).headers.get("location")).toBe("/settings/connections?youtube=connected");
    };
    const account = async () => (await (await call(`/api/churches/${churchId}/connections`)).json()) as ConnectionsResponse;
    // A ready sermon row is enough: the route answers (or queues) before any media is touched; nothing runs the worker after this test.
    const sermon = async () => (await db.insert(sermons).values({ churchId, title: "x", status: "ready", editRevision: 1, masterStorageKey: "m.mp4" }).returning())[0]!.id;
    const post = (id: string, body: object) => send("POST", `/api/sermons/${id}/youtube`, { editRevision: 1, title: "Sunday", ...body });
    const LINE = "This will post publicly to the YouTube channel of media@vertical.example. Post now?";

    await connect();
    expect((await account()).youtube).toMatchObject({ status: "connected", email: "media@vertical.example", channel: null, confirmPublicPost: true });

    // Public or Unlisted, unanswered: refused with the one line to ask. Nothing is queued.
    for (const visibility of ["public", "unlisted"]) {
      const res = await post(await sermon(), { visibility });
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ error: LINE, details: { confirmPublicPost: true } });
    }
    expect(await db.select().from(processingJobs).innerJoin(sermons, eq(sermons.id, processingJobs.sermonId)).where(eq(sermons.churchId, churchId))).toEqual([]);
    // Private, or scheduled (it goes up Private and the channel is named before it turns public), doesn't ask.
    expect((await post(await sermon(), { visibility: "private" })).status).toBe(202);
    expect((await post(await sermon(), { visibility: "public", publishAt: new Date(Date.now() + 3_600_000).toISOString() })).status).toBe(202);
    expect((await account()).youtube).toMatchObject({ confirmPublicPost: true });

    // Answered Post: queued, and the connection remembers. The next public post doesn't ask again.
    expect((await post(await sermon(), { visibility: "public", confirmedPublic: true })).status).toBe(202);
    expect((await account()).youtube).toMatchObject({ confirmPublicPost: false });
    expect((await post(await sermon(), { visibility: "unlisted" })).status).toBe(202);

    // Connecting again (maybe another account) asks again.
    await connect();
    expect((await account()).youtube).toMatchObject({ confirmPublicPost: true });
    expect((await post(await sermon(), { visibility: "public" })).status).toBe(409);

    // Once a post has named the channel, there's nothing to ask, and the channel comes with its page on YouTube.
    await db.update(youtubeConnections).set({ channelId: "UC-vertical-test", channelTitle: "Vertical Church (test)" }).where(eq(youtubeConnections.churchId, churchId));
    expect((await account()).youtube).toEqual({
      status: "connected",
      email: "media@vertical.example",
      channel: { id: "UC-vertical-test", title: "Vertical Church (test)", url: "https://www.youtube.com/channel/UC-vertical-test" },
      confirmPublicPost: false,
    });
    expect((await post(await sermon(), { visibility: "public" })).status).toBe(202);
  });
});

async function run(cmd: string[]): Promise<Uint8Array> {
  const p = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe" });
  const out = new Uint8Array(await new Response(p.stdout).arrayBuffer());
  if ((await p.exited) !== 0) throw new Error(await new Response(p.stderr).text());
  return out;
}
