/**
 * A recording split across files, handed over shuffled and misnamed: Studio orders the files from their seams,
 * trims the overlap, joins them without re-encoding, and the joined file becomes the sermon's raw upload.
 * Synthetic media only (ffmpeg lavfi). Skips when Postgres or ffmpeg is missing; STUDIO_REQUIRE_DB=1 makes a
 * missing database fail.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { churches } from "@studio/db";
import { createTestDatabase } from "@studio/db/testing";
import type { JoinResult, PartsOrder, SermonDetail, SermonSummary } from "@studio/shared";
import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app.ts";
import { probe, run } from "../src/media/ffmpeg.ts";
import { createLocalStorage } from "../src/media/storage.ts";

const tdb = await createTestDatabase();
const hasFfmpeg = Bun.which("ffmpeg") !== null && Bun.which("ffprobe") !== null;
const mediaDir = await mkdtemp(join(tmpdir(), "studio-multipart-"));
afterAll(async () => {
  await tdb?.drop();
  await rm(mediaDir, { recursive: true, force: true });
});

const BASE = "http://studio.test";
const exists = (path: string) => access(path).then(() => true, () => false);

/** One 24 s take (a slow, never-repeating zoom; room-noise-like sound), cut into files the way a camera might. */
async function makeParts(dir: string, cuts: { name: string; start: number; end: number }[]): Promise<string[]> {
  const source = join(dir, "take.mkv");
  await run("ffmpeg", [
    "-y", "-f", "lavfi", "-i", "mandelbrot=size=320x180:rate=30:start_scale=3:end_scale=0.3",
    "-f", "lavfi", "-i", "anoisesrc=color=pink:amplitude=0.2:seed=11:sample_rate=48000:duration=24",
    "-t", "24", "-c:v", "ffv1", "-c:a", "pcm_s16le", source,
  ]);
  const out: string[] = [];
  for (const c of cuts) {
    const path = join(dir, c.name);
    await run("ffmpeg", [
      "-y", "-ss", String(c.start), "-to", String(c.end), "-i", source,
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k", path,
    ]);
    out.push(path);
  }
  return out;
}

describe.skipIf(!tdb || !hasFfmpeg)("a recording in several files", () => {
  const db = tdb!.db;
  const storage = createLocalStorage(join(mediaDir, "media"), BASE);
  const app = createApp({ db, storage, publicBaseUrl: BASE, version: "test", youtube: null });
  const call = (path: string, init?: RequestInit) => app(new Request(`${BASE}${path}`, init));
  const post = (path: string, body: unknown) => call(path, { method: "POST", body: JSON.stringify(body) });

  test("AC:MULTI-JOIN-001 AC:MULTI-JOIN-002 AC:EDIT-AUTO-1 AC:DELETE-SERMON-3 shuffled, misnumbered files are ordered by their seams, the overlap is trimmed, and the join feeds the sermon", async () => {
    // True order: first 0–10 s, second 7–17 s (repeats 3 s of the first), third 17–24 s. File numbers lie.
    const [first, second, third] = await makeParts(mediaDir, [
      { name: "take2.mp4", start: 0, end: 10 },
      { name: "take3.mp4", start: 7, end: 17 },
      { name: "take1.mp4", start: 17, end: 24 },
    ]);
    const handedOver = [third!, first!, second!];
    const ids: Record<string, string> = {};
    for (const path of handedOver) {
      const id = crypto.randomUUID();
      const name = path.split("/").at(-1)!;
      const res = await call(`/api/uploads/${id}?name=${name}`, { method: "PUT", body: Bun.file(path) });
      expect(res.status).toBe(201);
      ids[name] = id;
    }

    const ordered = await post("/api/uploads/order", { parts: Object.entries(ids).map(([name, uploadId]) => ({ uploadId, name })) });
    expect(ordered.status).toBe(200);
    const order = (await ordered.json()) as PartsOrder;
    expect(order.parts.map((p) => p.name)).toEqual(["take2.mp4", "take3.mp4", "take1.mp4"]);
    expect(order.confidence).toBe("high");
    expect(order.parts[1]!.overlapSeconds).toBeCloseTo(3, 1);
    expect(order.parts[1]!.reason).toContain("repeat the end of take2.mp4");
    expect(order.parts[2]!.reason).toBe("Its first frame continues from the end of take3.mp4. The file numbers disagree.");

    const joinId = crypto.randomUUID();
    const joinBody = { joinId, uploadIds: order.parts.map((p) => p.uploadId) };
    const joined = await post("/api/uploads/join", joinBody);
    expect(joined.status).toBe(201);
    const result = (await joined.json()) as JoinResult;
    expect(result.method).toBe("copy");
    expect(result.trimmedSeconds).toBeCloseTo(3, 1);
    const stored = await probe(storage.pathFor(`uploads/${joinId}/original.mp4`));
    expect(stored.durationSeconds).toBeGreaterThan(23.8);
    expect(stored.durationSeconds).toBeLessThan(24.2);
    expect(stored.video?.codec).toBe("h264");

    // A retry returns the same file without joining again.
    const again = await post("/api/uploads/join", joinBody);
    expect(again.status).toBe(200);
    expect(((await again.json()) as JoinResult).durationSeconds).toBe(result.durationSeconds);

    // The joined recording is an ordinary upload: the sermon is made from it as before.
    const [church] = await db.insert(churches).values({ name: "Parts", slug: "parts" }).returning();
    const created = await post("/api/sermons", { churchId: church!.id, title: "Joined", rawUploadId: joinId });
    expect(created.status).toBe(201);
    const sermon = (await created.json()) as SermonSummary;
    expect(sermon.rawDurationSeconds).toBeCloseTo(stored.durationSeconds, 3);
    // AC:EDIT-AUTO-1: and its edit starts on its own, with nothing clicked.
    expect(sermon.status).toBe("processing");
    const detail = (await (await call(`/api/sermons/${sermon.id}`)).json()) as SermonDetail;
    expect(detail.editRevision).toBe(1);
    expect(detail.editJob).toMatchObject({ kind: "auto_edit", status: "queued" });

    // AC:DELETE-SERMON-3 Deleting the sermon deletes the joined recording and the files it was joined from.
    const folders = [joinId, ...Object.values(ids)].map((id) => join(mediaDir, "media", "uploads", id));
    for (const f of folders) expect(await exists(f)).toBe(true);
    expect((await call(`/api/sermons/${sermon.id}`, { method: "DELETE" })).status).toBe(204);
    for (const f of folders) expect(await exists(f)).toBe(false);
    expect((await call(`/api/sermons/${sermon.id}`)).status).toBe(404);
  }, 60_000);

  test("AC:MULTI-JOIN-003 files whose formats differ are encoded once to the first file's frame", async () => {
    const dir = await mkdtemp(join(mediaDir, "mixed-"));
    const [a, b] = await makeParts(dir, [
      { name: "C0001.MP4", start: 0, end: 5 },
      { name: "C0002.MP4", start: 5, end: 9 },
    ]);
    // The second file comes from another tool: smaller frame, odd frame rate, mono 44.1 kHz.
    const odd = join(dir, "C0002.mov");
    await run("ffmpeg", ["-y", "-i", b!, "-vf", "scale=256:144,fps=477960000/15948227", "-c:v", "mpeg4", "-c:a", "aac", "-ac", "1", "-ar", "44100", odd]);
    const uploadIds: string[] = [];
    for (const path of [a!, odd]) {
      const id = crypto.randomUUID();
      expect((await call(`/api/uploads/${id}?name=${path.split("/").at(-1)}`, { method: "PUT", body: Bun.file(path) })).status).toBe(201);
      uploadIds.push(id);
    }
    const res = await post("/api/uploads/join", { joinId: crypto.randomUUID(), uploadIds });
    expect(res.status).toBe(201);
    const result = (await res.json()) as JoinResult;
    expect(result.method).toBe("reencode");
    expect(result.video).toEqual({ width: 320, height: 180 });
    expect(result.durationSeconds).toBeGreaterThan(8.8);
    expect(result.durationSeconds).toBeLessThan(9.2);
  }, 60_000);
});
