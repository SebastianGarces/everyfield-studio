/**
 * Caption case (the "Bryan" bug): captions are stored as transcribed or typed, so a case-only fix is a change that
 * saves and re-renders, and clips stored in capitals before that are recased once from their transcript. Through the
 * HTTP route on a throwaway Postgres and a temp media folder; no render runs (the job row is the evidence here, the
 * rendered frame is in the PR's proof).
 */
import { afterAll, describe, expect, test } from "bun:test";
import { churches, churchSettings, clips, processingJobs, sermons } from "@studio/db";
import { createTestDatabase } from "@studio/db/testing";
import type { CaptionLine, ClipSummary } from "@studio/shared";
import { eq } from "drizzle-orm";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app.ts";
import { caseLegacyCaptions, styledLines } from "../src/clips/caption-look.ts";
import { wordsKey } from "../src/jobs/handlers/make-clips.ts";
import { createLocalStorage } from "../src/media/storage.ts";

const tdb = await createTestDatabase();
const mediaDir = await mkdtemp(join(tmpdir(), "studio-caption-case-"));
afterAll(async () => {
  await tdb?.drop();
  await rm(mediaDir, { recursive: true, force: true });
});

const BASE = "http://studio.test";
// The transcript heard "Brian"; the pastor's name is spelled "Bryan".
const words = [
  { text: "Thank", startSeconds: 10.0, endSeconds: 10.25 },
  { text: "you,", startSeconds: 10.3, endSeconds: 10.5 },
  { text: "Brian,", startSeconds: 10.6, endSeconds: 10.9 },
  { text: "for", startSeconds: 11.0, endSeconds: 11.1 },
  { text: "coming.", startSeconds: 11.2, endSeconds: 11.6 },
  { text: "God", startSeconds: 12.0, endSeconds: 12.2 },
  { text: "is", startSeconds: 12.3, endSeconds: 12.4 },
  { text: "near.", startSeconds: 12.5, endSeconds: 12.9 },
];
const line = (text: string, startSeconds: number, endSeconds: number, ws: number[]): CaptionLine => ({ text, startSeconds, endSeconds, words: ws });

describe.skipIf(!tdb)("caption case (throwaway Postgres)", () => {
  const db = tdb!.db;
  const storage = createLocalStorage(mediaDir, "");
  const app = createApp({ db, storage, publicBaseUrl: BASE, version: "test", youtube: null });
  const send = (path: string, body: unknown) => app(new Request(`${BASE}${path}`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));

  const seed = async (o: { captions: CaptionLine[]; captionsCased?: boolean }) => {
    const [church] = await db.insert(churches).values({ name: "Case Test Church", slug: `case-${crypto.randomUUID().slice(0, 8)}` }).returning();
    await db.insert(churchSettings).values({ churchId: church!.id });
    const [s] = await db.insert(sermons).values({ churchId: church!.id, title: "Near", status: "ready", editRevision: 1, durationSeconds: 60 }).returning();
    await storage.write(wordsKey(church!.id, s!.id, 1), JSON.stringify({ words }));
    const [c] = await db
      .insert(clips)
      .values({ sermonId: s!.id, title: "Thank you", startSeconds: 10, endSeconds: 13, editRevision: 1, status: "ready", captions: o.captions, ...(o.captionsCased === undefined ? {} : { captionsCased: o.captionsCased }) })
      .returning();
    return { clip: c!, sermon: s! };
  };
  const reload = async (id: string) => (await db.select().from(clips).where(eq(clips.id, id)))[0]!;

  test("AC:CAPTION-CASE-1 AC:CAPTION-CASE-2 a case-only fix (bryan to Bryan) is a change: it saves as typed and queues one re-render", async () => {
    const { clip } = await seed({ captions: [line("Thank you, bryan, for coming.", 0, 1.9, [0, 0.3, 0.6, 1.0, 1.2]), line("God is near.", 2, 2.9, [2, 2.3, 2.5])] });
    // Nothing changed: no new revision, no render.
    const same = await send(`/api/clips/${clip.id}/captions`, { captionRevision: 0, texts: ["Thank you, bryan, for coming.", "God  is near. "] });
    expect([same.status, ((await same.json()) as ClipSummary).captionRevision]).toEqual([200, 0]);

    const fixed = await send(`/api/clips/${clip.id}/captions`, { captionRevision: 0, texts: ["Thank you, Bryan, for coming.", "God is near."] });
    expect(fixed.status).toBe(202);
    const body = (await fixed.json()) as ClipSummary;
    // The API hands the editor the stored case, not capitals.
    expect(body.captions.map((l) => l.text)).toEqual(["Thank you, Bryan, for coming.", "God is near."]);
    const row = await reload(clip.id);
    expect({ revision: row.captionRevision, captions: row.captions.map((l) => l.text), cased: row.captionsCased }).toEqual({
      revision: 1,
      captions: ["Thank you, Bryan, for coming.", "God is near."],
      cased: true,
    });
    const renders = await db.select().from(processingJobs).where(eq(processingJobs.kind, "reel_render"));
    expect(renders.filter((j) => j.clipId === clip.id).map((j) => j.idempotencyKey)).toEqual([`reel_render:${clip.id}:c1`]);
  });

  test("AC:CAPTION-CASE-3 the render and the editor's preview draw the stored case", async () => {
    const { clip, sermon } = await seed({ captions: [line("Thank you, Bryan, for coming.", 0, 1.9, [0, 0.3, 0.6, 1.0, 1.2])] });
    expect((await styledLines(storage, clip, sermon)).map((l) => l.text)).toEqual(["Thank you, Bryan, for coming."]);
  });

  test("AC:CAPTION-CASE-4 a clip stored in capitals is recased once at start; a retyped name keeps its capital; no re-render", async () => {
    // As stored before this change: capitals, with "BRIAN" already retyped as "BRYAN".
    const { clip } = await seed({ captions: [line("THANK YOU, BRYAN, FOR COMING.", 0, 1.9, [0, 0.3, 0.6, 1.0, 1.2]), line("GOD IS NEAR.", 2, 2.9, [2, 2.3, 2.5])], captionsCased: false });
    expect(await caseLegacyCaptions(db, storage)).toBeGreaterThanOrEqual(1);
    const row = await reload(clip.id);
    expect({ captions: row.captions.map((l) => l.text), cased: row.captionsCased, revision: row.captionRevision }).toEqual({
      captions: ["Thank you, Bryan, for coming.", "God is near."],
      cased: true,
      revision: 0,
    });
    expect(row.captions.map((l) => l.words)).toEqual(clip.captions.map((l) => l.words));
    // Safe to run again: nothing left to recase.
    expect(await caseLegacyCaptions(db, storage)).toBe(0);
  });
});
