/**
 * End-to-end Slice 1 pipeline against a throwaway Postgres database and a temp media folder, using a
 * synthetic ffmpeg test pattern (never real footage). Skips when Postgres or ffmpeg is unavailable;
 * set STUDIO_REQUIRE_DB=1 to make a missing database fail instead.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { churches, churchSettings, processingJobs } from "@studio/db";
import { createTestDatabase } from "@studio/db/testing";
import { eq } from "drizzle-orm";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app.ts";
import { handlers } from "../src/jobs/handlers/index.ts";
import { claimNextJob, enqueueJob } from "../src/jobs/queue.ts";
import { runOnce } from "../src/jobs/worker.ts";
import { probe, run } from "../src/media/ffmpeg.ts";
import { createLocalStorage } from "../src/media/storage.ts";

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
  const app = createApp({ db, storage, publicBaseUrl: BASE, version: "test" });
  const call = (path: string, init?: RequestInit) => app(new Request(`${BASE}${path}`, init));

  test("/health is 200 with db ok against real Postgres", async () => {
    const res = await call("/health");
    expect(res.status).toBe(200);
    expect(((await res.json()) as { db: { ok: boolean } }).db.ok).toBe(true);
  });

  test("enqueueing the same idempotency key twice yields one job", async () => {
    const [church] = await db.insert(churches).values({ name: "Idem", slug: "idem" }).returning();
    const created = await call("/api/sermons", { method: "POST", body: JSON.stringify({ churchId: church!.id, title: "Idem" }) });
    const { id } = (await created.json()) as { id: string };
    const a = await enqueueJob(db, { sermonId: id, kind: "youtube_upload", idempotencyKey: `yt:${id}` });
    const b = await enqueueJob(db, { sermonId: id, kind: "youtube_upload", idempotencyKey: `yt:${id}` });
    expect(a.created).toBe(true);
    expect(b.created).toBe(false);
    expect(b.job.id).toBe(a.job.id);

    // Two workers racing for one job: exactly one wins.
    const [w1, w2] = await Promise.all([claimNextJob(db, "w1"), claimNextJob(db, "w2")]);
    expect([w1, w2].filter(Boolean)).toHaveLength(1);

    // Unwired YouTube fails with a named reason and is re-queued with backoff, not lost.
    const job = (w1 ?? w2)!;
    await db.update(processingJobs).set({ status: "queued" }).where(eq(processingJobs.id, job.id));
    await runOnce(db, storage, handlers, "w1");
    const [after] = await db.select().from(processingJobs).where(eq(processingJobs.id, job.id));
    expect(after!.status).toBe("queued");
    expect(after!.lastError).toContain("youtube_upload is not wired yet");
    await db.delete(processingJobs).where(eq(processingJobs.id, job.id));
  });

  test("rejects invalid sermon input with 422", async () => {
    const res = await call("/api/sermons", { method: "POST", body: JSON.stringify({ churchId: "nope", title: "" }) });
    expect(res.status).toBe(422);
  });

  test.skipIf(!hasFfmpeg)(
    "upload → auto edit → podcast RSS → 9:16 reel",
    async () => {
      const [church] = await db.insert(churches).values({ name: "Demo & Co", slug: "demo" }).returning();
      await db.insert(churchSettings).values({ churchId: church!.id, podcastTitle: "Demo Sermons" });

      const created = await call("/api/sermons", {
        method: "POST",
        body: JSON.stringify({ churchId: church!.id, title: "Synthetic Sermon", preachedOn: "2026-12-06" }),
      });
      expect(created.status).toBe(201);
      const sermon = (await created.json()) as { id: string };

      const list = (await (await call(`/api/sermons?churchId=${church!.id}`)).json()) as { sermons: { id: string }[] };
      expect(list.sermons.map((s) => s.id)).toEqual([sermon.id]);

      // Synthetic 4s 1280x720 test pattern with a tone.
      const fixture = join(mediaDir, "fixture.mp4");
      await run("ffmpeg", [
        "-y", "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30:duration=4",
        "-f", "lavfi", "-i", "sine=frequency=440:duration=4",
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", fixture,
      ]);
      const upload = await call(`/api/sermons/${sermon.id}/upload`, { method: "POST", body: Bun.file(fixture), headers: { "content-type": "video/mp4" } });
      expect(upload.status).toBe(202);

      expect(await runOnce(db, storage, handlers, "w")).toBe(true); // auto_edit
      expect(await runOnce(db, storage, handlers, "w")).toBe(true); // podcast_publish (enqueued by auto_edit)
      expect(await runOnce(db, storage, handlers, "w")).toBe(false); // no YouTube channel configured → nothing else

      const jobs = (await (await call(`/api/sermons/${sermon.id}/jobs`)).json()) as { jobs: { kind: string; status: string }[] };
      expect(jobs.jobs.map((j) => `${j.kind}:${j.status}`).sort()).toEqual(["auto_edit:succeeded", "podcast_publish:succeeded"]);

      const master = await probe(storage.pathFor(`churches/${church!.id}/sermons/${sermon.id}/master.mp4`));
      expect(master.video).toEqual({ width: 1920, height: 1080 });
      expect(master.hasAudio).toBe(true);
      expect(master.durationSeconds).toBeGreaterThan(3.5);

      const feed = await call("/podcast/demo/feed.xml");
      expect(feed.headers.get("content-type")).toContain("application/rss+xml");
      const xml = await feed.text();
      expect(xml).toContain("<title>Synthetic Sermon</title>");
      const enclosure = xml.match(/<enclosure url="([^"]+)"/)?.[1];
      expect(enclosure).toBeDefined();
      const audio = await call(new URL(enclosure!).pathname);
      expect(audio.status).toBe(200);
      expect((await audio.arrayBuffer()).byteLength).toBeGreaterThan(1000);

      const clip = await call(`/api/sermons/${sermon.id}/clips`, { method: "POST", body: JSON.stringify({ title: "Hook", startSeconds: 1, endSeconds: 3 }) });
      expect(clip.status).toBe(202);
      const tooLong = await call(`/api/sermons/${sermon.id}/clips`, { method: "POST", body: JSON.stringify({ title: "x", startSeconds: 1, endSeconds: 60 }) });
      expect(tooLong.status).toBe(422);

      expect(await runOnce(db, storage, handlers, "w")).toBe(true); // reel_render
      const { clipId } = (await clip.json()) as { clipId: string };
      const reelKey = `churches/${church!.id}/sermons/${sermon.id}/reels/${clipId}.mp4`;
      const reel = await probe(storage.pathFor(reelKey));
      expect(reel.video).toEqual({ width: 1080, height: 1920 });
      expect(reel.durationSeconds).toBeGreaterThan(1.8);
      expect(reel.durationSeconds).toBeLessThan(2.3);
      const download = await call(`/media/${reelKey}`);
      expect(download.headers.get("content-disposition")).toContain("attachment");
    },
    60_000,
  );
});
