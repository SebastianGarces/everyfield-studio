/**
 * Download share pack (spec: design repo `specs/clip-share-pack.md`), through the real route on a throwaway Postgres
 * and a temp media folder, with synthetic `lavfi` clips. The zip is unpacked with the system `unzip`.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { churches, churchSettings, clips, processingJobs, sermons } from "@studio/db";
import { createTestDatabase } from "@studio/db/testing";
import { GUIDE_RULE } from "@studio/shared";
import { eq } from "drizzle-orm";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app.ts";
import { run } from "../src/media/ffmpeg.ts";
import { sharePackDownload } from "../src/routes/share-pack.ts";
import { createLocalStorage, sermonKey } from "../src/media/storage.ts";

const tdb = await createTestDatabase();
const hasTools = Bun.which("ffmpeg") !== null && Bun.which("unzip") !== null;
const dir = await mkdtemp(join(tmpdir(), "studio-share-pack-"));
afterAll(async () => {
  await tdb?.drop();
  await rm(dir, { recursive: true, force: true });
});

const BASE = "http://studio.test";
/** The system `unzip`, which fails on a bad CRC or a broken archive. */
async function unzip(args: string[]) {
  const p = Bun.spawn(["unzip", ...args], { stdout: "pipe", stderr: "pipe" });
  const [code, err] = await Promise.all([p.exited, new Response(p.stderr).text()]);
  if (code !== 0) throw new Error(`unzip ${args.join(" ")} exited ${code}: ${err}`);
}
const sha = async (path: string) => new Bun.CryptoHasher("sha256").update(await readFile(path)).digest("hex");

describe.skipIf(!tdb || !hasTools)("Download share pack (throwaway Postgres)", () => {
  const db = tdb!.db;
  const storage = createLocalStorage(join(dir, "media"), BASE);
  const app = createApp({ db, storage, publicBaseUrl: BASE, version: "test", youtube: null, podcastOwnerEmail: "media@example.org", transcriber: async () => null });
  const call = (path: string, init?: RequestInit) => app(new Request(`${BASE}${path}`, init));

  test("AC:SHARE-PACK-2 AC:SHARE-PACK-3 AC:SHARE-PACK-4 AC:SHARE-PACK-5 AC:SHARE-PACK-6 AC:SHARE-PACK-NO-CLOUD one zip of the finished clips in posting order, byte-identical, with a post guide of the hand-edited words", async () => {
    const [church] = await db.insert(churches).values({ name: "Vertical Test Church", slug: "share-pack-test" }).returning();
    await db.insert(churchSettings).values({ churchId: church!.id, timezone: "America/Chicago" });
    const [s] = await db.insert(sermons).values({ churchId: church!.id, title: "Who Is Like the Lord? | Micah 7", preachedOn: "2026-12-06", status: "ready", editRevision: 2 }).returning();
    expect((await call(`/api/sermons/${s!.id}/share-pack.zip`)).status).toBe(409); // no clips yet

    // Five clips of the current edit (inserted out of order, two with the same title), one still rendering, and one
    // from an earlier edit.
    const make = async (title: string, startSeconds: number, editRevision = 2, status: "ready" | "rendering" = "ready", extra: Partial<typeof clips.$inferInsert> = {}) => {
      const key = sermonKey(church!.id, s!.id, `reels/${crypto.randomUUID()}.mp4`);
      await run("ffmpeg", [
        "-y", "-f", "lavfi", "-i", `testsrc2=size=108x192:rate=10`, "-f", "lavfi", "-i", `sine=frequency=${200 + startSeconds}:sample_rate=16000`,
        "-t", "2", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-shortest", await storage.prepareWrite(key),
      ]);
      const [c] = await db
        .insert(clips)
        .values({ sermonId: s!.id, title, startSeconds, endSeconds: startSeconds + 40, editRevision, status, storageKey: key, socialCaption: `AI post for ${title}.\n\n#faith`, ...extra })
        .returning();
      return c!;
    };
    const scheduled = await make("Who pardons sin?", 300, 2, "ready", {
      youtubeVideoId: "vidSched", youtubeTitle: "Who pardons sin? #Shorts", youtubeVisibility: "private", youtubePublishAt: new Date("2030-01-05T15:00:00Z"), youtubeCaptionRevision: 0,
    });
    const edited = await make("AI title", 20);
    const posted = await make("Same title", 120, 2, "ready", { youtubeVideoId: "vidPosted", youtubeTitle: "Same title", youtubeVisibility: "public", youtubeCaptionRevision: 0 });
    const twin = await make("Same title", 200);
    const plain = await make("He delights in mercy", 400);
    await make("Still rendering", 500, 2, "rendering");
    // A finished row whose file is gone from disk: left out and counted, not a failed download.
    const gone = await make("File gone", 450);
    await rm(storage.pathFor(gone.storageKey!));
    await make("From the old edit", 10, 1);

    // A hand edit through the post editor's route.
    const put = await call(`/api/clips/${edited.id}/post`, { method: "PUT", body: JSON.stringify({ title: "My own title: grace", socialCaption: "Words I wrote myself.\n\n#grace" }) });
    expect(put.status).toBe(200);

    // The download makes no outside call (no cloud upload) and starts no job.
    const jobsBefore = await db.select().from(processingJobs);
    const realFetch = globalThis.fetch;
    let outside = 0;
    globalThis.fetch = (async () => {
      outside++;
      throw new Error("no network in the share pack");
    }) as unknown as typeof fetch;
    // Over a real socket, as the browser gets it: the API's own Bun.serve, downloaded with curl.
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: app, idleTimeout: 0 });
    let head: string;
    let body: Uint8Array;
    try {
      const curl = Bun.spawn(["curl", "-sS", "-D", join(dir, "headers.txt"), "-o", join(dir, "pack.zip"), `${server.url}api/sermons/${s!.id}/share-pack.zip`]);
      expect(await curl.exited).toBe(0);
      head = await readFile(join(dir, "headers.txt"), "utf8");
      body = new Uint8Array(await readFile(join(dir, "pack.zip")));
    } finally {
      globalThis.fetch = realFetch;
      server.stop(true);
    }
    expect(outside).toBe(0);
    expect(await db.select().from(processingJobs)).toEqual(jobsBefore);

    // Criterion 2: one zip with the sermon's title and Sunday's date.
    const header = (name: string) => new RegExp(`^${name}: (.*)\r$`, "im").exec(head)?.[1];
    expect(head).toStartWith("HTTP/1.1 200");
    expect(header("content-type")).toBe("application/zip");
    // Bun.serve sends a streamed body chunked; if a Content-Length is ever sent, it must be the real length.
    const length = header("content-length");
    if (length) expect(Number(length)).toBe(body.byteLength);
    else expect(header("transfer-encoding")).toBe("chunked");
    const folder = "Who Is Like the Lord - Micah 7 - 2026-12-06 - clips";
    expect(header("content-disposition")).toBe(`attachment; filename="${folder}.zip"; filename*=UTF-8''${encodeURIComponent(`${folder}.zip`)}`);

    const zipPath = join(dir, "pack.zip");
    await unzip(["-tq", zipPath]); // every CRC checks out
    const out = join(dir, "unzipped");
    await unzip(["-q", zipPath, "-d", out]);
    expect(await readdir(out)).toEqual([folder]);

    // Criterion 3: the finished clips of this edit, numbered in posting order, byte for byte the published files.
    const inOrder = [edited, posted, twin, scheduled, plain];
    const names = ["01 - My own title - grace.mp4", "02 - Same title.mp4", "03 - Same title.mp4", "04 - Who pardons sin.mp4", "05 - He delights in mercy.mp4"];
    expect((await readdir(join(out, folder))).sort()).toEqual([...names, "Post guide.txt"].sort());
    for (const [i, c] of inOrder.entries()) expect(await sha(join(out, folder, names[i]!))).toBe(await sha(storage.pathFor(c.storageKey!)));

    // Criteria 4, 5, 6: the guide, from the rows, with the hand edit and the posted and scheduled marks.
    const guide = await readFile(join(out, folder, "Post guide.txt"), "utf8");
    expect(guide).toStartWith("﻿POST GUIDE: Who Is Like the Lord? | Micah 7\nVertical Test Church · Sunday, December 6, 2026\n");
    const section = (name: string) => guide.split(`\n${name}\n`)[1]!.split(GUIDE_RULE)[1]!;
    expect(section(names[0]!)).toContain("Title:\nMy own title: grace\n\nInstagram post text:\nWords I wrote myself.\n\n#grace\n\nYouTube Shorts title:\nMy own title: grace\n\nYouTube:\nNot posted yet");
    expect(guide).not.toContain("AI title");
    expect(section(names[1]!)).toContain("YouTube:\nPOSTED (Public). Don't post it there again. https://youtube.com/shorts/vidPosted");
    expect(section(names[2]!)).toContain("Instagram post text:\nAI post for Same title.\n\n#faith\n\nYouTube Shorts title:\nSame title\n\nYouTube:\nNot posted yet");
    expect(section(names[3]!)).toContain("YouTube Shorts title:\nWho pardons sin? #Shorts\n\nYouTube:\nSCHEDULED. Goes public Saturday, January 5, 2030 at 9:00 AM CST.");
    expect(guide).toContain("2 more clips were still rendering or didn't render, so they aren't in this pack.");
    expect(guide).not.toContain("File gone");

    // Over the size limit: a 413 with what to do, before any file is read.
    const tooBig = await sharePackDownload({ db, storage }, s!.id, { maxBytes: 10_000 });
    expect(tooBig.status).toBe(413);
    expect(await tooBig.json()).toEqual({ error: "These clips are too big for one zip. Download them one at a time." });
    expect(guide).not.toContain("From the old edit");
  });
});
