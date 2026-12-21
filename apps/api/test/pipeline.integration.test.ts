/**
 * The Slice 1 edit pipeline end to end, against a throwaway Postgres database and a temp media folder, through
 * the public HTTP routes and the real worker. Media is synthetic (ffmpeg lavfi, see fixtures.ts), never real
 * footage. Skips when Postgres or ffmpeg is missing; STUDIO_REQUIRE_DB=1 makes a missing database fail.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { churches, churchSettings, processingJobs, sermons } from "@studio/db";
import { createTestDatabase } from "@studio/db/testing";
import { type JobSummary, type SermonDetail, SermonListResponse } from "@studio/shared";
import { eq, sql } from "drizzle-orm";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app.ts";
import { handlers } from "../src/jobs/handlers/index.ts";
import { NonRetryableError } from "../src/jobs/errors.ts";
import { claimNextJob, enqueueJob, failJob, releaseJobs } from "../src/jobs/queue.ts";
import { runOnce } from "../src/jobs/worker.ts";
import { probe } from "../src/media/ffmpeg.ts";
import { createLocalStorage } from "../src/media/storage.ts";
import { makeBumpers, makeService, serviceLayout } from "./fixtures.ts";

// Boundaries from audio alone, whatever transcriber this machine has: the synthetic speech has no words.
process.env.STUDIO_TRANSCRIBER = "none";
const tdb = await createTestDatabase();
const hasFfmpeg = Bun.which("ffmpeg") !== null && Bun.which("ffprobe") !== null;
const mediaDir = await mkdtemp(join(tmpdir(), "studio-media-"));
afterAll(async () => {
  await tdb?.drop();
  await rm(mediaDir, { recursive: true, force: true });
});

const BASE = "http://studio.test";

describe.skipIf(!tdb)("api + job queue (throwaway Postgres)", () => {
  const db = tdb!.db;
  const storage = createLocalStorage(mediaDir, BASE);
  const app = createApp({ db, storage, publicBaseUrl: BASE, version: "test", youtube: null });
  const call = (path: string, init?: RequestInit) => app(new Request(`${BASE}${path}`, init));
  const post = (path: string, body: unknown) => call(path, { method: "POST", body: JSON.stringify(body) });
  const upload = async (path: string) => {
    const id = crypto.randomUUID();
    const res = await call(`/api/uploads/${id}?name=${encodeURIComponent(path.split("/").at(-1)!)}`, { method: "PUT", body: Bun.file(path) });
    expect(res.status).toBe(201);
    return id;
  };
  const detail = async (id: string) => (await (await call(`/api/sermons/${id}`)).json()) as SermonDetail;
  const work = async () => {
    let n = 0;
    while (await runOnce(db, storage, handlers, "test-worker")) n++;
    return n;
  };

  test("INV-jobs: one idempotency key is one job, and two workers never claim the same job", async () => {
    const [church] = await db.insert(churches).values({ name: "Idem", slug: "idem" }).returning();
    const fixture = join(mediaDir, "idem.mp4");
    await makeService(fixture, serviceLayout({ songSeconds: 2, announcementSeconds: 1, segments: 1, segmentSeconds: 2, outroSeconds: 1 }), "320x180");
    const rawUploadId = await upload(fixture);
    const input = { churchId: church!.id, title: "Idem", rawUploadId };
    const first = await post("/api/sermons", input);
    const second = await post("/api/sermons", input); // a double-clicked Upload
    expect([first.status, second.status]).toEqual([201, 200]);
    const { id } = (await first.json()) as { id: string };
    expect(((await second.json()) as { id: string }).id).toBe(id);
    // AC:EDIT-AUTO-2: a double-clicked Upload starts the edit once. (Cleared here: the rest uses a job of its own.)
    const edits = await db.select().from(processingJobs).where(eq(processingJobs.sermonId, id));
    expect(edits.map((j) => [j.kind, j.idempotencyKey])).toEqual([["auto_edit", `auto_edit:${id}:r1`]]);
    await db.delete(processingJobs).where(eq(processingJobs.sermonId, id));

    const a = await enqueueJob(db, { sermonId: id, kind: "youtube_upload", idempotencyKey: `yt:${id}` });
    const b = await enqueueJob(db, { sermonId: id, kind: "youtube_upload", idempotencyKey: `yt:${id}` });
    expect([a.created, b.created, b.job.id === a.job.id]).toEqual([true, false, true]);
    const [w1, w2] = await Promise.all([claimNextJob(db, "w1"), claimNextJob(db, "w2")]);
    expect([w1, w2].filter(Boolean)).toHaveLength(1);

    // A worker shutting down hands its job back without spending an attempt.
    const owner = w1 ? "w1" : "w2";
    expect(await releaseJobs(db, owner)).toBe(1);
    const back = await claimNextJob(db, "w3");
    expect(back).toMatchObject({ id: a.job.id, attempts: 1 });

    // A failure that repeats every time fails at once, with attempts left; any other failure retries.
    expect(await failJob(db, back!, new Error("disk hiccup"))).toBe("retrying");
    await db.update(processingJobs).set({ runAfter: sql`now()` }).where(eq(processingJobs.id, a.job.id));
    const again = await claimNextJob(db, "w3");
    expect(again!.attempts).toBeLessThan(again!.maxAttempts);
    expect(await failJob(db, again!, new NonRetryableError("ffmpeg cannot decode the closing clip"))).toBe("failed");
    await db.delete(processingJobs).where(eq(processingJobs.id, a.job.id));
  });

  test.skipIf(!hasFfmpeg)(
    "AC:UPLOAD-1 AC:EDIT-2 AC:EDIT-3 AC:NUDGE-4 upload → edit → nudge → re-render, nothing published",
    async () => {
      const [church] = await db.insert(churches).values({ name: "Demo & Co", slug: "demo" }).returning();
      await db.insert(churchSettings).values({ churchId: church!.id, podcastTitle: "Demo Sermons", youtubeChannelId: "UC-test" });

      // A short raw service: song, announcements, song, a 3-part sermon with 2.5 s pauses, closing song. Songs
      // are over a minute: shorter music between speech is treated as an interlude inside the sermon.
      const layout = serviceLayout({ songSeconds: 70, announcementSeconds: 5, segments: 3, segmentSeconds: 5, outroSeconds: 8 });
      const raw = join(mediaDir, "service.mp4");
      await makeService(raw, layout, "640x360");
      const clips = await makeBumpers(mediaDir, { opening: 2, closing: 1.5 });

      // AC:UPLOAD-1: no clips → the list says so; with clips → listed as uploaded with its length.
      const bare = await post("/api/sermons", { churchId: church!.id, title: "No clips", rawUploadId: await upload(raw) });
      expect(bare.status).toBe(201);
      const rawUploadId = await upload(raw);
      const created = await post("/api/sermons", {
        churchId: church!.id,
        title: "Synthetic Sermon",
        preachedOn: "2026-12-06",
        rawUploadId,
        openingUploadId: await upload(clips.opening),
        closingUploadId: await upload(clips.closing),
      });
      expect(created.status).toBe(201);
      const { id } = (await created.json()) as { id: string };
      const list = SermonListResponse.parse(await (await call(`/api/sermons?churchId=${church!.id}`)).json());
      const row = list.sermons.find((s) => s.id === id)!;
      expect(row).toMatchObject({ status: "processing", hasOpeningClip: true, hasClosingClip: true, durationSeconds: null });
      expect(row.rawDurationSeconds).toBeCloseTo(layout.totalSeconds, 0);
      expect(list.sermons.find((s) => s.title === "No clips")).toMatchObject({ hasOpeningClip: false, hasClosingClip: false });

      // AC:EDIT-AUTO-1: creating the sermon starts its edit, with no click. Creating it again (a retried request)
      // queues nothing more, and a click on Edit sermon from the page as it was (revision 0) gets the same job.
      const queued = await detail(id);
      expect(queued.editRevision).toBe(1);
      const job = queued.editJob!;
      expect(job).toMatchObject({ kind: "auto_edit", status: "queued" });
      expect(job.steps.map((s) => s.status)).toEqual(Array(6).fill("pending"));
      const retried = await post("/api/sermons", { churchId: church!.id, title: "Synthetic Sermon", rawUploadId });
      expect(retried.status).toBe(200);
      const click = await post(`/api/sermons/${id}/edit`, { baseRevision: 0 });
      expect(click.status).toBe(200);
      expect(((await click.json()) as { job: JobSummary }).job.id).toBe(job.id);
      expect((await db.select().from(processingJobs).where(eq(processingJobs.sermonId, id))).length).toBe(1);

      // Both sermons' edits, each with its YouTube copy suggestion: nothing is published (AC:NUDGE-4)
      expect(await work()).toBe(4);
      const d = await detail(id);
      expect(d.status).toBe("ready");
      expect(d.editJob!.steps.every((s) => s.status === "done")).toBe(true);
      // AI is off here: the YouTube copy job skips and says why, and Write with AI can run it again later (once
      // AI is on) instead of leaving the revision stuck on the placeholder description.
      expect(d.publishing.youtube.suggestion).toBeNull();
      expect(d.publishing.youtube.copyJob!.steps.map((s) => [s.status, s.detail])).toEqual([
        ["skipped", "AI is off (STUDIO_AI=off, or the selected AI CLI is not installed)"],
        ["skipped", "AI is off (STUDIO_AI=off, or the selected AI CLI is not installed)"],
      ]);
      expect((await post(`/api/sermons/${id}/youtube/copy`, { editRevision: d.editRevision })).status).toBe(202);
      expect(await work()).toBe(1);

      // AC:EDIT-2: the songs and announcements are gone; the first and last sermon words are kept.
      expect(d.boundaryMethod).toBe("audio");
      expect(d.sermonStartSeconds!).toBeLessThanOrEqual(layout.sermonStartSeconds);
      expect(d.sermonStartSeconds!).toBeGreaterThan(layout.sermonStartSeconds - 1.5); // inside the pause before it
      expect(d.sermonEndSeconds!).toBeGreaterThanOrEqual(layout.sermonEndSeconds);
      expect(d.sermonEndSeconds!).toBeLessThan(layout.sermonEndSeconds + 2); // inside the pause after it

      // AC:EDIT-3: both pauses shortened; clips first and last; audio present; length adds up.
      const report = d.report!;
      expect(report.pausesShortened).toBe(layout.sermonPauses);
      const master = await probe(storage.pathFor(decodeURIComponent(d.masterUrl!.slice("/media/".length))));
      expect(master.hasAudio).toBe(true);
      expect(master.video).toMatchObject({ width: 640, height: 360 });
      const sermonSeconds = report.sermonEndSeconds - report.sermonStartSeconds - report.pauseSecondsRemoved;
      expect(master.durationSeconds).toBeCloseTo(2 + sermonSeconds + 1.5, 0);
      expect(master.durationSeconds).toBeLessThan(layout.totalSeconds - 30);

      // HTTP Range: the player can seek.
      const ranged = await call(d.masterUrl!, { headers: { range: "bytes=100-199" } });
      expect(ranged.status).toBe(206);
      expect(ranged.headers.get("content-range")).toMatch(/^bytes 100-199\/\d+$/);
      expect((await ranged.arrayBuffer()).byteLength).toBe(100);

      // AC:NUDGE-4: start 1 s later, end 1 s earlier (into speech) → the re-render reuses the analysis and is
      // 2 s shorter. (Moving an end outward into silence adds little: long pauses are still shortened.)
      const nudged = await post(`/api/sermons/${id}/edit`, {
        baseRevision: d.editRevision,
        startSeconds: d.sermonStartSeconds! + 1,
        endSeconds: d.sermonEndSeconds! - 1,
      });
      expect(nudged.status).toBe(202);
      expect(await work()).toBe(2);
      const n = await detail(id);
      expect(n.editJob!.steps.filter((s) => s.status === "skipped").map((s) => s.key)).toEqual(["extract_audio", "analyze_audio", "detect_sermon"]);
      expect(n.boundaryMethod).toBe("manual");
      expect(n.detectedStartSeconds).toBe(d.sermonStartSeconds);
      expect(report.outputDurationSeconds - n.report!.outputDurationSeconds).toBeCloseTo(2, 0);
      expect(n.masterUrl).not.toBe(d.masterUrl);
      expect((await call(d.masterUrl!)).status).toBe(404); // the old render is cleaned up

      // AC:EDIT-BENEDICTION: a benediction the full edit stored (4 s inside the closing song here; its words are not
      // read on a re-render) is kept after the sermon on the next re-render: sermon, then it, then the closing clip.
      // The sermon's own end stays; the report says where the benediction is.
      const benediction = { startSeconds: layout.sermonEndSeconds + 3.5, endSeconds: layout.sermonEndSeconds + 7.5, line: "The Lord bless you and keep you.", by: "ai" as const };
      await db.update(sermons).set({ closing: benediction }).where(eq(sermons.id, id));
      const again = await post(`/api/sermons/${id}/edit`, { baseRevision: n.editRevision, startSeconds: n.sermonStartSeconds!, endSeconds: n.sermonEndSeconds! });
      expect(again.status).toBe(202);
      expect(await work()).toBe(2);
      const b = await detail(id);
      expect(b.status).toBe("ready");
      expect(b.sermonEndSeconds).toBe(n.sermonEndSeconds);
      expect(b.report).toMatchObject({ sermonEndSeconds: n.sermonEndSeconds, closingStartSeconds: benediction.startSeconds, closingEndSeconds: benediction.endSeconds, closingKeptSeconds: 4 });
      const withBenediction = await probe(storage.pathFor(decodeURIComponent(b.masterUrl!.slice("/media/".length))));
      expect(withBenediction.durationSeconds - n.report!.outputDurationSeconds).toBeCloseTo(4, 0);
      expect(b.report!.outputDurationSeconds).toBeCloseTo(withBenediction.durationSeconds, 1);

      const jobs = (await (await call(`/api/sermons/${id}/jobs`)).json()) as { jobs: JobSummary[] };
      expect(jobs.jobs.map((j) => j.kind).sort()).toEqual(["auto_edit", "auto_edit", "auto_edit", "youtube_copy", "youtube_copy", "youtube_copy"]);
    },
    120_000,
  );
});
