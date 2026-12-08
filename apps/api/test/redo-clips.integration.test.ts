/**
 * Redo clips (spec: design repo `specs/redo-clips.md`, criteria 1–8), through the HTTP routes and the real worker on
 * a throwaway Postgres and a temp media folder. The sermon is seeded as already edited (a synthetic `lavfi` master), so
 * any re-edit would show as an auto_edit job. The transcriber and the language model are stand-ins (no paid calls);
 * reel renders are stubbed to "ready" here, since the real 1080×1920 render is covered by publish.integration and the
 * PR's proof.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { churches, churchSettings, clips, processingJobs, sermons } from "@studio/db";
import { createTestDatabase } from "@studio/db/testing";
import { type ClipSummary, redoConfirmLine, redoPlan, type SermonDetail } from "@studio/shared";
import { eq } from "drizzle-orm";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app.ts";
import { CLIP_COPY_SYSTEM } from "../src/ai/copy.ts";
import type { AiBackend } from "../src/ai/model.ts";
import { JUDGE_RUBRIC } from "../src/clips/judge.ts";
import type { Transcriber, TranscriptSegment } from "../src/edit/transcriber.ts";
import { handlers } from "../src/jobs/handlers/index.ts";
import type { JobHandlers } from "../src/jobs/types.ts";
import { runOnce } from "../src/jobs/worker.ts";
import { run } from "../src/media/ffmpeg.ts";
import { createLocalStorage, type MediaStorage, sermonKey } from "../src/media/storage.ts";

const tdb = await createTestDatabase();
const hasFfmpeg = Bun.which("ffmpeg") !== null;
const mediaDir = await mkdtemp(join(tmpdir(), "studio-redo-"));
afterAll(async () => {
  await tdb?.drop();
  await rm(mediaDir, { recursive: true, force: true });
});

/** Hears five sentences over and over, a word every 0.4 s, from 1 s into whatever it is given. */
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
    async transcribe(_wav, range) {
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
 * The language model. As the judge: `judge.count` runs of whole sentences of 32+ s, one sentence apart, starting at
 * `judge.from` seconds. As the copywriter: titles that name the church the prompt gives, so a title shows which
 * church details it was written with. Every copy prompt is kept.
 */
const judge = { from: 0, count: 5 };
const copyPrompts: string[] = [];
function fakeModel(): AiBackend {
  const usage = { model: "test-model-1", inputTokens: 10, outputTokens: 10, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 0 };
  return {
    name: "test model",
    async complete({ system, prompt }) {
      if (system === JUDGE_RUBRIC) {
        const sentences = [...prompt.matchAll(/^\[(\d+)\] ([\d.]+)-([\d.]+) /gm)].map((m) => ({ start: Number(m[2]), end: Number(m[3]) }));
        const out: Record<string, unknown>[] = [];
        let i = sentences.findIndex((s) => s.start >= judge.from);
        for (let j = i; i >= 0 && j < sentences.length && out.length < judge.count; j++) {
          if (sentences[j]!.end - sentences[i]!.start < 32) continue;
          out.push({ firstSentence: i, lastSentence: j, standalone: 4, punch: 4, hook: 4, ending: 4, noDanglingReferences: 4, reason: "A full thought.", title: `Judge pick ${out.length + 1}` });
          i = j += 2;
        }
        return { output: { clips: out }, usage };
      }
      expect(system).toBe(CLIP_COPY_SYSTEM);
      copyPrompts.push(prompt);
      const church = /<sermon church="([^"]+)"/.exec(prompt)![1];
      const ids = [...prompt.matchAll(/<clip id="([^"]+)"/g)].map((m) => m[1]!);
      return { output: { clips: ids.map((id, i) => ({ id, title: `${church} title ${i + 1}`, caption: `${church} post ${i + 1}.`, hashtags: ["faith", "#Micah", "#church"] })) }, usage };
    },
  };
}

/**
 * Storage that fails on purpose: words-cache writes while `failing.on` (a redo that breaks after picking its moments),
 * and removing a reel file while `failing.remove` (a cleanup error after the swap).
 */
const failing = { on: false, remove: false };
function flakyStorage(inner: MediaStorage): MediaStorage {
  return new Proxy(inner, {
    get(target, prop, receiver) {
      if (prop === "write") {
        return (key: string, data: unknown) => {
          if (failing.on && key.includes("/work/words-")) throw new Error("disk full (test)");
          return (target.write as (k: string, d: unknown) => Promise<unknown>)(key, data);
        };
      }
      if (prop === "remove") {
        return (key: string) => {
          if (failing.remove && key.includes("/reels/")) return Promise.reject(new Error("permission denied (test)"));
          return target.remove(key);
        };
      }
      return Reflect.get(target, prop, receiver);
    },
  });
}

const BASE = "http://studio.test";

describe.skipIf(!tdb || !hasFfmpeg)("Redo clips (throwaway Postgres)", () => {
  const db = tdb!.db;
  const storage = createLocalStorage(mediaDir, BASE);
  const transcriber = async () => fakeTranscriber();
  const app = createApp({ db, storage, publicBaseUrl: BASE, version: "test", youtube: null, podcastOwnerEmail: "media@example.org", transcriber });
  const call = (path: string, init?: RequestInit) => app(new Request(`${BASE}${path}`, init));
  const send = (method: string, path: string, body: unknown) => call(path, { method, body: JSON.stringify(body) });
  const detail = async (id: string) => (await (await call(`/api/sermons/${id}`)).json()) as SermonDetail;
  // Reel renders stubbed: the clip is "ready" (the real render is proven elsewhere).
  const testHandlers: JobHandlers = {
    ...handlers,
    reel_render: {
      async run(job) {
        await db.update(clips).set({ status: "ready" }).where(eq(clips.id, job.clipId!));
        return {};
      },
    },
  };
  const work = async () => {
    let n = 0;
    while (await runOnce(db, flakyStorage(storage), testHandlers, "test-worker", { youtube: null, transcriber, aligner: async () => null, ai: async () => fakeModel() })) n++;
    return n;
  };
  const rows = async (sermonId: string) => db.select().from(clips).where(eq(clips.sermonId, sermonId));
  const jobsOf = async (sermonId: string, kind: string) => (await db.select().from(processingJobs).where(eq(processingJobs.sermonId, sermonId))).filter((j) => j.kind === kind);
  const byStart = (a: ClipSummary[]) => a.toSorted((x, y) => x.startSeconds - y.startSeconds);
  /** A church and an already-edited sermon: a synthetic master of `seconds` at edit revision 1. */
  const readySermon = async (slug: string, seconds: number) => {
    const [church] = await db.insert(churches).values({ name: "Vertical Test Church", slug }).returning();
    await db.insert(churchSettings).values({ churchId: church!.id });
    const [s] = await db.insert(sermons).values({ churchId: church!.id, title: "Who Is Like the Lord?" }).returning();
    const masterKey = sermonKey(church!.id, s!.id, "master-r1.mp4");
    await run("ffmpeg", [
      "-y", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=10", "-f", "lavfi", "-i", "sine=frequency=220:sample_rate=16000",
      "-t", String(seconds), "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-shortest", await storage.prepareWrite(masterKey),
    ]);
    await db.update(sermons).set({ status: "ready", editRevision: 1, masterStorageKey: masterKey, durationSeconds: seconds }).where(eq(sermons.id, s!.id));
    return { church: church!, id: s!.id, masterKey };
  };
  /** First-time Make clips with the judge picking `count` moments from the start; the clips by start time. */
  const makeFirst = async (id: string, count: number) => {
    judge.from = 0;
    judge.count = count;
    expect((await send("POST", `/api/sermons/${id}/clips`, { editRevision: 1 })).status).toBe(202);
    await work();
    return byStart((await detail(id)).publishing.clips.clips);
  };

  test(
    "AC:REDO-1 AC:REDO-2 AC:REDO-3 AC:REDO-4 AC:REDO-5 AC:REDO-6 AC:REDO-7 AC:REDO-8 redo replaces untouched clips from the current edit, keeps posted, scheduled and hand-edited ones, and a failed redo changes nothing",
    async () => {
      // An already-edited sermon: a 9-minute synthetic master at edit revision 1.
      const { church, id, masterKey } = await readySermon("redo-test", 540);
      const masterBefore = (await stat(storage.pathFor(masterKey))).mtimeMs;

      // First-time Make clips is as before: once per edit, a second click joins the same job.
      judge.from = 0;
      judge.count = 5;
      expect((await send("POST", `/api/sermons/${id}/clips`, { editRevision: 1 })).status).toBe(202);
      await work();
      expect((await send("POST", `/api/sermons/${id}/clips`, { editRevision: 1 })).status).toBe(200);
      expect(await work()).toBe(0);
      let d = await detail(id);
      const first = byStart(d.publishing.clips.clips);
      expect(first).toHaveLength(5);
      expect(first.map((c) => c.title)).toEqual([1, 2, 3, 4, 5].map((n) => `Vertical Test Church title ${n}`));
      expect(d.publishing.clips).toMatchObject({ round: 0, redo: null, job: { status: "succeeded" } });
      const [posted, scheduled, captioned, trimmed, untouched] = first as [ClipSummary, ClipSummary, ClipSummary, ClipSummary, ClipSummary];

      // Posted and scheduled (as the YouTube upload leaves them), a caption fix and a trim (through their routes).
      await db.update(clips).set({ youtubeVideoId: "vid-posted", youtubeTitle: posted.title, youtubeVisibility: "public", youtubeCaptionRevision: 0 }).where(eq(clips.id, posted.id));
      await db
        .update(clips)
        .set({ youtubeVideoId: "vid-scheduled", youtubeTitle: scheduled.title, youtubeVisibility: "private", youtubePublishAt: new Date(Date.now() + 86_400_000), youtubeCaptionRevision: 0 })
        .where(eq(clips.id, scheduled.id));
      const texts = captioned.captions.map((l) => l.text);
      texts[0] = "Micah says";
      expect((await send("PUT", `/api/clips/${captioned.id}/captions`, { captionRevision: 0, texts })).status).toBe(202);
      expect((await send("PUT", `/api/clips/${trimmed.id}/window`, { captionRevision: 0, startSeconds: trimmed.startSeconds + 1, endSeconds: trimmed.startSeconds + 31 })).status).toBe(202);
      // Saving the post text unchanged is not a hand edit.
      expect((await send("PUT", `/api/clips/${untouched.id}/post`, { title: untouched.title, socialCaption: untouched.socialCaption })).status).toBe(200);
      await work();

      // ── Criteria 1, 2: what the confirm says, and nothing changes before it is confirmed ──
      d = await detail(id);
      const plan = redoPlan(d.publishing.clips.clips, d.editRevision);
      expect(plan.replace.map((c) => c.id)).toEqual([untouched.id]);
      expect(plan.keep.map((c) => c.id).sort()).toEqual([posted.id, scheduled.id, captioned.id, trimmed.id].sort());
      expect(redoConfirmLine(plan.replace.length, plan.keep.length)).toBe("Replace 1 clip. Keep 4 posted or edited clips.");
      const before = await rows(id);
      const jobsBefore = await db.select().from(processingJobs).where(eq(processingJobs.sermonId, id));
      await detail(id);
      expect(await rows(id)).toEqual(before);
      expect(await db.select().from(processingJobs).where(eq(processingJobs.sermonId, id))).toEqual(jobsBefore);
      // A tab from an older round is refused, and nothing changes.
      expect((await send("POST", `/api/sermons/${id}/clips/redo`, { editRevision: 1, round: 7 })).status).toBe(409);
      expect(await rows(id)).toEqual(before);

      // ── Criteria 3, 4, 5, 6, 7: confirm ──
      await db.update(churches).set({ name: "Grace Fellowship" }).where(eq(churches.id, church!.id)); // the church's current details
      judge.from = untouched.endSeconds + 1;
      judge.count = 3;
      const confirm = await send("POST", `/api/sermons/${id}/clips/redo`, { editRevision: 1, round: 0 });
      const twice = await send("POST", `/api/sermons/${id}/clips/redo`, { editRevision: 1, round: 0 }); // double click
      expect([confirm.status, twice.status]).toEqual([202, 200]);
      // Progress shows as for the first Make clips: the same job kind and steps, as the clips state's job.
      d = await detail(id);
      expect(d.publishing.clips.job).toMatchObject({ kind: "make_clips", status: "queued", steps: [{ key: "transcribe" }, { key: "pick_moments" }, { key: "write_copy" }] });
      expect(d.publishing.clips.redo).toEqual({ clipId: null });
      expect(await rows(id)).toEqual(before); // still nothing changed while it waits
      await work();
      d = await detail(id);
      const job = d.publishing.clips.job!;
      expect(job.status).toBe("succeeded");
      expect(job.steps.map((x) => x.status)).toEqual(["done", "done", "done"]);
      expect(d.publishing.clips.round).toBe(1);
      const after = await rows(id);
      // The untouched clip is gone; the four kept rows are exactly as they were.
      expect(after.find((c) => c.id === untouched.id)).toBeUndefined();
      for (const k of [posted, scheduled, captioned, trimmed]) expect(after.find((c) => c.id === k.id)).toEqual(before.find((c) => c.id === k.id)!);
      // Three new clips from the same edit (no re-edit), with new captions and copy written with the current details.
      const fresh = after.filter((c) => c.round === 1);
      expect(fresh).toHaveLength(3);
      expect(fresh.every((c) => c.editRevision === 1 && c.captions.length > 3 && c.status === "ready" && c.handEditedAt === null)).toBe(true);
      expect(fresh.map((c) => c.title).sort()).toEqual([1, 2, 3].map((n) => `Grace Fellowship title ${n}`));
      expect(fresh.map((c) => c.socialCaption).sort()).toEqual([1, 2, 3].map((n) => `Grace Fellowship post ${n}.\n\n#faith #Micah #church`));
      expect(copyPrompts.at(-1)).toContain('church="Grace Fellowship"');
      expect(fresh.every((c) => c.startSeconds > untouched.endSeconds)).toBe(true); // none repeats a kept clip
      expect(await jobsOf(id, "auto_edit")).toHaveLength(0);
      expect((await db.select().from(sermons).where(eq(sermons.id, id)))[0]).toMatchObject({ editRevision: 1, masterStorageKey: masterKey });
      expect((await stat(storage.pathFor(masterKey))).mtimeMs).toBe(masterBefore);
      // Nothing was posted: no YouTube job at all.
      expect(await jobsOf(id, "clip_youtube_upload")).toHaveLength(0);
      // Kept clips show beside the new ones, in one list for this edit, each with why it stayed.
      const shown = d.publishing.clips.clips.filter((c) => c.editRevision === d.editRevision);
      expect(shown).toHaveLength(7);
      const keepOf = (c: ClipSummary) => redoPlan([c], 1).keep.length === 1;
      expect(shown.filter(keepOf).map((c) => [c.id, c.handEdited, c.youtube?.id ?? null, c.round]).sort()).toEqual(
        [
          [posted.id, false, "vid-posted", 0],
          [scheduled.id, false, "vid-scheduled", 0],
          [captioned.id, true, null, 0],
          [trimmed.id, true, null, 0],
        ].sort(),
      );

      // ── Criterion 6 for title and post text, and criterion 8: a redo that fails partway ──
      const [n1, n2, n3] = byStart(shown.filter((c) => c.round === 1)) as [ClipSummary, ClipSummary, ClipSummary];
      expect((await send("PUT", `/api/clips/${n1.id}/post`, { title: "My own title", socialCaption: n1.socialCaption })).status).toBe(200);
      expect((await send("PUT", `/api/clips/${n2.id}/post`, { title: n2.title, socialCaption: "My own post text #grace" })).status).toBe(200);
      d = await detail(id);
      const plan2 = redoPlan(d.publishing.clips.clips, 1);
      expect(plan2.replace.map((c) => c.id)).toEqual([n3.id]);
      expect(redoConfirmLine(plan2.replace.length, plan2.keep.length)).toBe("Replace 1 clip. Keep 6 posted or edited clips.");
      const beforeFail = await rows(id);
      judge.from = n3.endSeconds + 1;
      judge.count = 1;
      failing.on = true;
      expect((await send("POST", `/api/sermons/${id}/clips/redo`, { editRevision: 1, round: 1 })).status).toBe(202);
      await work();
      // The first attempt failed; the retry waits out its backoff. Run it now: it fails the same way.
      await db.update(processingJobs).set({ runAfter: new Date() }).where(eq(processingJobs.status, "queued"));
      await work();
      d = await detail(id);
      expect(d.publishing.clips.job).toMatchObject({ status: "failed", lastError: "The new clips couldn't be made. Your clips are as they were." });
      expect(d.publishing.clips.redo).toEqual({ clipId: null });
      expect(d.publishing.clips.round).toBe(1);
      expect(await rows(id)).toEqual(beforeFail);
      // Try again: the same request runs the same job again.
      failing.on = false;
      const retry = await send("POST", `/api/sermons/${id}/clips/redo`, { editRevision: 1, round: 1 });
      expect(retry.status).toBe(202);
      expect(((await retry.json()) as { job: { id: string } }).job.id).toBe(d.publishing.clips.job!.id);
      await work();
      d = await detail(id);
      expect(d.publishing.clips).toMatchObject({ round: 2, job: { status: "succeeded" } });
      const afterRetry = await rows(id);
      expect(afterRetry.find((c) => c.id === n3.id)).toBeUndefined();
      for (const k of beforeFail.filter((c) => c.id !== n3.id)) expect(afterRetry.find((c) => c.id === k.id)).toEqual(k);
      expect(afterRetry.filter((c) => c.round === 2)).toHaveLength(1);

      // ── Criterion 6: Redo this one replaces just that clip ──
      expect((await send("POST", `/api/sermons/${id}/clips/redo`, { editRevision: 1, round: 2, clipId: posted.id })).status).toBe(409); // never a posted one
      judge.from = 0;
      judge.count = 5;
      const one = await send("POST", `/api/sermons/${id}/clips/redo`, { editRevision: 1, round: 2, clipId: captioned.id });
      expect(one.status).toBe(202);
      expect((await detail(id)).publishing.clips.redo).toEqual({ clipId: captioned.id });
      await work();
      const afterOne = await rows(id);
      expect(afterOne.find((c) => c.id === captioned.id)).toBeUndefined();
      for (const k of afterRetry.filter((c) => c.id !== captioned.id)) expect(afterOne.find((c) => c.id === k.id)).toEqual(k);
      const replacement = afterOne.filter((c) => c.round === 3);
      expect(replacement).toHaveLength(1);
      // The moment nearest the one it replaces, with new captions and copy.
      expect(replacement[0]!.startSeconds).toBeLessThan(captioned.endSeconds);
      expect(replacement[0]!.endSeconds).toBeGreaterThan(captioned.startSeconds);
      expect(replacement[0]!.captions[0]!.text).not.toBe("MICAH SAYS");
      expect(replacement[0]!.title).toBe("Grace Fellowship title 1");
      expect(await jobsOf(id, "clip_youtube_upload")).toHaveLength(0);
      expect(await jobsOf(id, "auto_edit")).toHaveLength(0);
    },
    240_000,
  );
  test("AC:REDO-8 (review S1) a redo that fails the same way on every try doesn't block the next redo", async () => {
    const { id } = await readySermon("redo-s1", 300);
    const [gone, other] = (await makeFirst(id, 3)) as [ClipSummary, ClipSummary, ClipSummary];
    // Redo this one, then the pastor removes that clip before the redo runs: it fails for good, plainly.
    expect((await send("POST", `/api/sermons/${id}/clips/redo`, { editRevision: 1, round: 0, clipId: gone.id })).status).toBe(202);
    expect((await call(`/api/clips/${gone.id}`, { method: "DELETE" })).status).toBe(204);
    await work();
    let d = await detail(id);
    expect(d.publishing.clips.job).toMatchObject({ status: "failed", lastError: "That clip was removed, so there was nothing to redo. Your clips are as they were." });
    // Try again repeats it (the clip is gone) ...
    expect((await send("POST", `/api/sermons/${id}/clips/redo`, { editRevision: 1, round: 0, clipId: gone.id })).status).toBe(404);
    // ... but Redo clips is still offered, and works: it reuses the failed job for the same round.
    expect(redoPlan(d.publishing.clips.clips, 1).replace.length).toBe(2);
    judge.from = 0;
    judge.count = 3;
    const again = await send("POST", `/api/sermons/${id}/clips/redo`, { editRevision: 1, round: 0 });
    expect(again.status).toBe(202);
    expect(((await again.json()) as { job: { id: string } }).job.id).toBe(d.publishing.clips.job!.id);
    await work();
    d = await detail(id);
    expect(d.publishing.clips).toMatchObject({ round: 1, redo: { clipId: null }, job: { status: "succeeded" } });
    expect(d.publishing.clips.clips.map((c) => c.id)).not.toContain(other.id);
    expect(d.publishing.clips.clips.filter((c) => c.round === 1).length).toBeGreaterThan(0);
  });

  test("AC:REDO-5 (review S2) a clip whose YouTube upload was interrupted is kept, with its upload job", async () => {
    const { id } = await readySermon("redo-s2", 300);
    const [interrupted] = (await makeFirst(id, 3)) as [ClipSummary, ClipSummary, ClipSummary];
    // The upload session was saved, then the job failed: the video may exist on YouTube, and a retry would resume it.
    await db.update(clips).set({ youtubeUploadUri: "https://upload.example/session/1", youtubeCaptionRevision: 0, youtubeTitle: interrupted.title }).where(eq(clips.id, interrupted.id));
    const [upload] = await db
      .insert(processingJobs)
      .values({ sermonId: id, clipId: interrupted.id, kind: "clip_youtube_upload", status: "failed", idempotencyKey: `clip_youtube_upload:${interrupted.id}:c0`, payload: { clipId: interrupted.id }, lastError: "network" })
      .returning();
    const d = await detail(id);
    const plan = redoPlan(d.publishing.clips.clips, 1);
    expect(plan.keep.map((c) => c.id)).toEqual([interrupted.id]);
    const before = (await rows(id)).find((c) => c.id === interrupted.id);
    judge.from = 0;
    judge.count = 3;
    expect((await send("POST", `/api/sermons/${id}/clips/redo`, { editRevision: 1, round: 0 })).status).toBe(202);
    await work();
    expect((await detail(id)).publishing.clips).toMatchObject({ round: 1, job: { status: "succeeded" } });
    expect((await rows(id)).find((c) => c.id === interrupted.id)).toEqual(before!);
    expect((await db.select().from(processingJobs).where(eq(processingJobs.id, upload!.id)))[0]).toMatchObject({ status: "failed", clipId: interrupted.id });
    // No new moment repeats it.
    const fresh = (await rows(id)).filter((c) => c.round === 1);
    expect(fresh.every((c) => c.endSeconds <= interrupted.startSeconds || c.startSeconds >= interrupted.endSeconds)).toBe(true);
  });

  test("AC:REDO-8 (review S4) once the new clips are in, a file-cleanup error is logged, not reported as a failed redo", async () => {
    const { church, id } = await readySermon("redo-s4", 300);
    const [first] = (await makeFirst(id, 3)) as [ClipSummary, ClipSummary, ClipSummary];
    // A rendered file for a clip the redo replaces, which can't be removed.
    const reelKey = sermonKey(church.id, id, `reels/${first.id}-c0.mp4`);
    await storage.write(reelKey, "not really a video");
    await db.update(clips).set({ storageKey: reelKey }).where(eq(clips.id, first.id));
    failing.remove = true;
    judge.from = 0;
    judge.count = 3;
    expect((await send("POST", `/api/sermons/${id}/clips/redo`, { editRevision: 1, round: 0 })).status).toBe(202);
    await work();
    failing.remove = false;
    const d = await detail(id);
    expect(d.publishing.clips.job).toMatchObject({ status: "succeeded", lastError: null, attempts: 1 });
    expect(d.publishing.clips.round).toBe(1);
    expect(d.publishing.clips.clips.map((c) => c.id)).not.toContain(first.id);
    expect(await storage.exists(reelKey)).toBe(true); // left behind, logged
  });
});
