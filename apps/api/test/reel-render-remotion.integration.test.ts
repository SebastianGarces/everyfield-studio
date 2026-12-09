/**
 * The Remotion branch of reel-render, end to end through the real handler: a short synthetic clip (ffmpeg lavfi), a
 * throwaway database, the default renderer (Remotion). Checks the wiring the unit tests cannot: the clip's style and the
 * church's branding (colours, logo from local storage) reach the layer, the layer has one frame per clip frame, words
 * appear on their frame in the encoded reel, sound stays in sync, a long title gets an AI overlay title (a fake model),
 * and a clip with nothing to draw skips the layer. Skips when Postgres or ffmpeg is missing; STUDIO_REQUIRE_DB=1
 * makes a missing database fail.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { aiUsage, churches, churchSettings, clips, processingJobs, sermons } from "@studio/db";
import { createTestDatabase } from "@studio/db/testing";
import { logoLayout, REGIONS } from "@studio/captions";
import { eq } from "drizzle-orm";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AiBackend, NO_USAGE } from "../src/ai/model.ts";
import { CAPTION_STRIP } from "../src/clips/captions.ts";
import { reelRender } from "../src/jobs/handlers/reel-render.ts";
import { probe, run } from "../src/media/ffmpeg.ts";
import { createLocalStorage, sermonKey } from "../src/media/storage.ts";

const tdb = await createTestDatabase();
const hasFfmpeg = Bun.which("ffmpeg") !== null && Bun.which("ffprobe") !== null;
const mediaDir = await mkdtemp(join(tmpdir(), "studio-reel-remotion-"));
const savedRenderer = process.env.STUDIO_CAPTION_RENDERER;
// The default renderer is under test: no STUDIO_CAPTION_RENDERER at all.
delete process.env.STUDIO_CAPTION_RENDERER;
afterAll(async () => {
  // Test files share one process: put the env back exactly (assigning undefined would store the string "undefined").
  if (savedRenderer !== undefined) process.env.STUDIO_CAPTION_RENDERER = savedRenderer;
  await tdb?.drop();
  await rm(mediaDir, { recursive: true, force: true });
});

const FPS = 30000 / 1001;
/** Where the test's red 300x180 logo goes with no logo choice made: top left, small. */
const LOGO_BOX = logoLayout({ aspect: 300 / 180, hasTag: false, hasLowerThird: false }).logo;
const frameOf = (s: number) => Math.round(s * FPS);

/**
 * Mean redness of a region of an mp4's frame at `seconds`: red minus the larger of green and blue, per pixel, so the
 * test pattern's yellow (which fills the logo corner) scores 0 and a red logo about 255.
 */
async function redness(path: string, seconds: number, r: { left: number; right: number; top: number; bottom: number }): Promise<number> {
  const rgb = await new Response(
    Bun.spawn(["ffmpeg", "-v", "error", "-ss", String(seconds), "-i", path, "-frames:v", "1", "-vf", `crop=${r.right - r.left - 20}:${r.bottom - r.top - 20}:${r.left + 10}:${r.top + 10}`, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], {
      stdout: "pipe",
    }).stdout,
  ).bytes();
  let red = 0;
  for (let i = 0; i < rgb.length; i += 3) red += rgb[i]! - Math.max(rgb[i + 1]!, rgb[i + 2]!);
  return red / (rgb.length / 3);
}

/** Share of near-white pixels in a region of an mp4's frame at `seconds` (0..1). */
async function whiteShare(path: string, seconds: number, r: { left: number; right: number; top: number; bottom: number }): Promise<number> {
  const gray = await new Response(
    Bun.spawn(["ffmpeg", "-v", "error", "-ss", String(seconds), "-i", path, "-frames:v", "1", "-vf", `crop=${r.right - r.left}:${r.bottom - r.top}:${r.left}:${r.top},format=gray`, "-f", "rawvideo", "-"], { stdout: "pipe" }).stdout,
  ).bytes();
  let white = 0;
  for (const v of gray) if (v > 235) white++;
  return white / gray.length;
}

/** Mean absolute difference of a region (default: the captions) between two frames of an mp4 (0..255). */
async function captionDiff(path: string, a: number, b: number, r: { left: number; right: number; top: number; bottom: number } = REGIONS.captions): Promise<number> {
  const crop = `crop=${r.right - r.left}:${r.bottom - r.top}:${r.left}:${r.top}`;
  const buf = await new Response(
    Bun.spawn(["ffmpeg", "-v", "error", "-i", path, "-vf", `select='eq(n\\,${a})+eq(n\\,${b})',${crop},format=gray`, "-fps_mode", "vfr", "-f", "rawvideo", "-"], { stdout: "pipe" }).stdout,
  ).bytes();
  const n = buf.length / 2;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += Math.abs(buf[i]! - buf[n + i]!);
  return sum / n;
}

describe.skipIf(!tdb || !hasFfmpeg)("reel-render with the Remotion caption renderer", () => {
  const db = tdb!.db;
  const storage = createLocalStorage(join(mediaDir, "media"), "http://studio.test/media");

  /** A model that answers every overlay-title ask with `answer`. */
  const fakeAi = (answer: string): AiBackend => ({ name: "fake model", complete: async () => ({ output: { overlayTitle: answer }, usage: NO_USAGE }) });

  async function renderClip(
    captions: { text: string; startSeconds: number; endSeconds: number; words: number[] }[],
    title: string,
    o: { style?: "Bold" | "Clean" | "KaraokeBanner"; settings?: Partial<typeof churchSettings.$inferInsert>; logo?: boolean; ai?: AiBackend } = {},
  ) {
    const [church] = await db.insert(churches).values({ name: "Test Church", slug: `t-${crypto.randomUUID()}` }).returning();
    let brandLogoKey: string | undefined;
    if (o.logo) {
      // A solid red 300x180 PNG logo in local media storage.
      brandLogoKey = `churches/${church!.id}/brand/logo.png`;
      await run("ffmpeg", ["-y", "-f", "lavfi", "-i", "color=c=red:s=300x180", "-frames:v", "1", await storage.prepareWrite(brandLogoKey)]);
    }
    await db.insert(churchSettings).values({ churchId: church!.id, ...o.settings, ...(brandLogoKey ? { brandLogoKey, brandLogoOn: true } : {}) });
    const [s] = await db.insert(sermons).values({ churchId: church!.id, title: "Test sermon", preacher: "Pastor Example" }).returning();
    const masterKey = sermonKey(church!.id, s!.id, "master-r1.mp4");
    // A 32 s 640x360 test pattern (small, so ffmpeg is quick; reels must be 30 s or more) with a tone, at the NTSC rate sermons usually come in.
    await run("ffmpeg", [
      "-y", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=30000/1001",
      "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000",
      "-t", "32", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", await storage.prepareWrite(masterKey),
    ]);
    await db.update(sermons).set({ status: "ready", editRevision: 1, masterStorageKey: masterKey }).where(eq(sermons.id, s!.id));
    const [c] = await db
      .insert(clips)
      .values({ sermonId: s!.id, title, startSeconds: 0.5, endSeconds: 31, editRevision: 1, captions, framing: "crop", cropX: 219, captionStyle: o.style ?? null })
      .returning();
    const [job] = await db.insert(processingJobs).values({ kind: "reel_render", sermonId: s!.id, clipId: c!.id, payload: { captionRevision: 0 }, idempotencyKey: `t-${c!.id}` }).returning();
    const steps: string[] = [];
    const result = await reelRender.run(job!, {
      db,
      storage,
      log: () => {},
      youtube: null,
      transcriber: null as never,
      aligner: null as never,
      ai: async () => o.ai ?? null,
      step: async (_k, _s, detail) => {
        if (detail) steps.push(detail);
      },
      signal: new AbortController().signal,
    });
    return { path: storage.pathFor((result as { key: string }).key), steps, clipId: c!.id, result };
  }

  test(
    "AC:caption-timing the layer is drawn and overlaid: each word appears on its frame, one layer frame per clip frame, sound in sync",
    async () => {
      const words = [0.5, 0.9, 1.4, 2.2, 2.9];
      const { path, steps } = await renderClip([{ text: "GRACE IS A FREE GIFT", startSeconds: 0.5, endSeconds: 3.6, words }], "A Test Title", {
        style: "Bold",
        settings: { brandColors: ["#e63946"] },
      });
      expect(steps).toContain("captions");
      const p = await probe(path);
      expect(p.video?.width).toBe(1080);
      expect(p.video?.height).toBe(1920);
      const frames = Number(
        Bun.spawnSync(["ffprobe", "-v", "error", "-count_frames", "-select_streams", "v:0", "-show_entries", "stream=nb_read_frames", "-of", "csv=p=0", path]).stdout.toString().trim(),
      );
      expect(Math.abs(frames - frameOf(30.5))).toBeLessThanOrEqual(1);
      // Each word start changes the caption region on its frame, and the frame before it is unchanged from the one
      // before that (the background test pattern moves, so compare against its own motion).
      for (const w of words) {
        const f = frameOf(w);
        const on = await captionDiff(path, f - 1, f);
        const before = await captionDiff(path, f - 2, f - 1);
        expect({ w, changedOnItsFrame: on > before + 1 }).toEqual({ w, changedOnItsFrame: true });
      }
      const streams = JSON.parse(
        Bun.spawnSync(["ffprobe", "-v", "error", "-show_entries", "stream=codec_type,start_time,duration", "-of", "json", path]).stdout.toString(),
      ).streams as { codec_type: string; start_time: string; duration: string }[];
      const v = streams.find((x) => x.codec_type === "video")!;
      const a = streams.find((x) => x.codec_type === "audio")!;
      expect(Math.abs(Number(v.start_time) - Number(a.start_time))).toBeLessThan(0.03);
      expect(Math.abs(Number(v.duration) - Number(a.duration))).toBeLessThan(0.1);
    },
    300_000,
  );

  test(
    "a clip with nothing to draw (no captions, title off in the default look) skips the layer",
    async () => {
      const { path, steps } = await renderClip([], "A Title The Default Look Hides");
      expect(steps).not.toContain("captions");
      expect((await probe(path)).video?.height).toBe(1920);
    },
    300_000,
  );

  test(
    "AC:branding the church's logo (from local storage) is drawn top-left; a long title on screen gets an AI overlay title, kept on the clip",
    async () => {
      const title = "When the greatest problem of all was never what we knew but who we loved";
      const { path, clipId } = await renderClip([{ text: "GRACE IS A FREE GIFT", startSeconds: 0.5, endSeconds: 3.6, words: [0.5, 0.9, 1.4, 2.2, 2.9] }], title, {
        style: "Clean",
        settings: { brandColors: ["#1d4ed8"] },
        logo: true,
        ai: fakeAi("Who We Loved"),
      });
      // The logo box at 2 s (the default, top left and small, for a 300x180 logo): red, where the test pattern alone is not.
      expect(await redness(path, 2, LOGO_BOX)).toBeGreaterThan(120);
      const [row] = await db.select().from(clips).where(eq(clips.id, clipId));
      expect({ shortTitle: row!.shortTitle, shortTitleFor: row!.shortTitleFor }).toEqual({ shortTitle: "Who We Loved", shortTitleFor: title });
      const usage = await db.select().from(aiUsage).where(eq(aiUsage.feature, "short_title"));
      expect(usage.length).toBe(1);
    },
    300_000,
  );

  test(
    "AC:renderer-kill-switch STUDIO_CAPTION_RENDERER=resvg renders today's captions end to end: no Remotion layer, no branding",
    async () => {
      process.env.STUDIO_CAPTION_RENDERER = "resvg";
      try {
        const { path, steps, result } = await renderClip([{ text: "GRACE IS A FREE GIFT", startSeconds: 0.5, endSeconds: 3.6, words: [0.5, 0.9, 1.4, 2.2, 2.9] }], "A Test Title", {
          style: "Clean",
          logo: true,
        });
        expect((result as { renderer: string }).renderer).toBe("resvg");
        expect(steps).not.toContain("captions");
        expect((await probe(path)).video?.height).toBe(1920);
        // resvg draws its own white strip low in the frame while the caption is on screen, and nothing after it.
        const strip = { left: 40, right: 1040, top: CAPTION_STRIP.top, bottom: CAPTION_STRIP.top + CAPTION_STRIP.height };
        const during = await whiteShare(path, 3.2, strip);
        const after = await whiteShare(path, 10, strip);
        expect(during).toBeGreaterThan(after + 0.03);
        // The church's logo is a Remotion-only feature: the logo corner shows only the test pattern.
        expect(await redness(path, 2, LOGO_BOX)).toBeLessThan(60);
      } finally {
        delete process.env.STUDIO_CAPTION_RENDERER;
      }
    },
    300_000,
  );
});
