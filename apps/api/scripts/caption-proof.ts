/**
 * Render one real clip through the actual reel-render handler with each caption renderer/style, against a
 * THROWAWAY database (createTestDatabase: created, migrated, dropped) and a temp media dir. Never the live app's
 * database or media: the master is only read (symlinked into the temp dir).
 *
 *   [PROOF_RUNS=n] bun apps/api/scripts/caption-proof.ts <master.mp4> <clip.json> <words.json> <out-dir> [variant ...]
 *
 * clip.json: { title, start_seconds, end_seconds, crop_x, captions }. words.json: { words: [{text, start}] } (for
 * sentence case). Each variant is set up as Studio stores it: the church's branding row and the clip's own look. Writes <out-dir>/<variant>.mp4 and <out-dir>/proof-times.json.
 */
import { createTestDatabase } from "@studio/db/testing";
import { churches, churchSettings, clips, processingJobs, sermons } from "@studio/db";
import type { CaptionStyleId } from "@studio/shared";
import { eq } from "drizzle-orm";
import { copyFile, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { captionBundle } from "../src/clips/remotion-captions.ts";
import { wordsKey } from "../src/jobs/handlers/make-clips.ts";
import { reelRender } from "../src/jobs/handlers/reel-render.ts";
import { run } from "../src/media/ffmpeg.ts";
import { createLocalStorage, sermonKey } from "../src/media/storage.ts";

const [master, clipPath, wordsPath, outDir, ...only] = process.argv.slice(2);
if (!master || !clipPath || !wordsPath || !outDir) throw new Error("usage: caption-proof.ts <master.mp4> <clip.json> <words.json> <out-dir> [variant ...]");
const clip = JSON.parse(await Bun.file(clipPath).text());
const words: { text: string; start: number; end: number }[] = JSON.parse(await Bun.file(wordsPath).text()).words;
await mkdir(outDir, { recursive: true });

// A placeholder logo (synthetic, no real church mark): a white ring and bar on transparency, stored like an upload.
const logoPng = join(outDir, "placeholder-logo.png");
await run("ffmpeg", ["-y", "-f", "lavfi", "-i", "color=c=black:s=300x120", "-vf", "drawbox=x=4:y=4:w=112:h=112:color=white:t=14,drawbox=x=140:y=30:w=150:h=24:color=white:t=fill,drawbox=x=140:y=70:w=100:h=18:color=white:t=fill,format=rgba,colorkey=black:0.1:0", "-frames:v", "1", logoPng]);

const LONG_TITLE = "Our Greatest Problem Was Never Ignorance, It Was Always the Sin We Carry in Our Hearts Every Single Day";
type Settings = Partial<typeof churchSettings.$inferInsert> & { logo?: boolean };
type Look = Partial<Pick<typeof clips.$inferInsert, "showTitle" | "scriptureDisplay" | "scriptureReference" | "scriptureText" | "shortTitle" | "shortTitleFor">>;
type Variant = { name: string; renderer: "resvg" | "remotion"; style?: CaptionStyleId | null; title?: string; speaker?: string | null; settings?: Settings; look?: Look };
const BRAND: Settings = { brandColors: ["#1b2a6b", "#f2c14e"], logo: true, speakerName: "Pastor Jordan Example" };
const scripture = (display: "tag" | "card"): Look => ({ scriptureDisplay: display, scriptureReference: "Matthew 1:21", scriptureText: "He will save his people from their sins." });
const variants: Variant[] = [
  { name: "resvg-baseline", renderer: "resvg" },
  // A clip made before styles, church with no style picked: Captions only.
  { name: "default-CaptionsOnly", renderer: "remotion", style: null, speaker: "Pastor Jordan Example" },
  { name: "default-CaptionsOnly-brand-logo", renderer: "remotion", style: null, settings: BRAND },
  ...(["KaraokeBanner", "Bold", "Pop", "Clean", "OnAir", "Glow"] as const).map((style) => ({ name: `${style}-brand-logo`, renderer: "remotion" as const, style, settings: BRAND, look: { showTitle: true } })),
  { name: "KaraokeBanner-plain", renderer: "remotion", style: "KaraokeBanner", look: { showTitle: false } },
  { name: "KaraokeBanner-longtitle-shortTitle", renderer: "remotion", style: "KaraokeBanner", title: LONG_TITLE, look: { shortTitle: "Our Real Problem Was Sin", shortTitleFor: LONG_TITLE } },
  { name: "Clean-longtitle-noShortTitle", renderer: "remotion", style: "Clean", title: LONG_TITLE },
  { name: "KaraokeBanner-brand-logo-tag", renderer: "remotion", style: "KaraokeBanner", settings: { ...BRAND, brandFont: "Poppins" }, look: scripture("tag") },
  { name: "Bold-pale-contrastfix", renderer: "remotion", style: "Bold", settings: { brandColors: ["#fff59d"], logo: true }, look: { showTitle: true } },
  { name: "OnAir-nospeaker", renderer: "remotion", style: "OnAir", speaker: null },
  { name: "Glow-scripture-card", renderer: "remotion", style: "Glow", settings: BRAND, look: scripture("card") },
  // Today's pipeline again, so the ratio uses the load at both ends of the run.
  { name: "resvg-baseline-end", renderer: "resvg" },
];
const picked = only.length ? variants.filter((v) => only.includes(v.name)) : variants;
// PROOF_RUNS=n repeats the picked variants n times, interleaved (a, b, a, b, ...), named "<variant>#k".
const runs = Math.max(1, Number(process.env.PROOF_RUNS) || 1);
const chosen = runs === 1 ? picked : Array.from({ length: runs }, (_, k) => picked.map((v) => ({ ...v, name: `${v.name}#${k + 1}` }))).flat();

const tdb = await createTestDatabase();
if (!tdb) throw new Error("Postgres is not reachable for a throwaway database");
const media = await mkdtemp(join(tmpdir(), "studio-caption-proof-"));
const timesPath = join(outDir, "proof-times.json");
const times: Record<string, unknown> = (await Bun.file(timesPath).exists()) ? JSON.parse(await Bun.file(timesPath).text()) : {};
try {
  const db = tdb.db;
  const storage = createLocalStorage(media, "http://127.0.0.1/media");
  // Bundle the compositions first, as a long-running worker already has, so the first Remotion run isn't charged for it.
  if (chosen.some((v) => v.renderer === "remotion")) await captionBundle();
  for (const v of chosen) {
    const [church] = await db.insert(churches).values({ name: "Proof Church", slug: `proof-${v.name}-${Date.now()}` }).returning();
    const { logo, ...settings } = v.settings ?? {};
    const brandLogoKey = logo ? `churches/${church!.id}/brand/logo.png` : null;
    if (brandLogoKey) await copyFile(logoPng, await storage.prepareWrite(brandLogoKey));
    await db.insert(churchSettings).values({ churchId: church!.id, ...settings, brandLogoKey, brandLogoOn: Boolean(brandLogoKey) });
    const [s] = await db.insert(sermons).values({ churchId: church!.id, title: "Proof sermon", speakerOverride: v.speaker ?? null }).returning();
    const masterKey = sermonKey(church!.id, s!.id, "master-r1.mp4");
    await symlink(master, await storage.prepareWrite(masterKey));
    await db.update(sermons).set({ status: "ready", editRevision: 1, masterStorageKey: masterKey }).where(eq(sermons.id, s!.id));
    // The transcript cache make-clips leaves (master times), so captions get their sentence case back.
    await storage.write(
      wordsKey(church!.id, s!.id, 1),
      JSON.stringify({ transcriber: "proof", words: words.map((w) => ({ text: w.text, startSeconds: w.start + clip.start_seconds, endSeconds: w.end + clip.start_seconds })) }),
    );
    const [c] = await db
      .insert(clips)
      .values({ sermonId: s!.id, title: v.title ?? clip.title, startSeconds: clip.start_seconds, endSeconds: clip.end_seconds, editRevision: 1, captions: clip.captions, framing: "crop", cropX: clip.crop_x, captionStyle: v.style ?? null, ...v.look })
      .returning();
    const [job] = await db.insert(processingJobs).values({ kind: "reel_render", sermonId: s!.id, clipId: c!.id, payload: { captionRevision: 0 }, idempotencyKey: `proof-${v.name}-${c!.id}` }).returning();
    process.env.STUDIO_CAPTION_RENDERER = v.renderer;
    const load = Bun.spawnSync(["sysctl", "-n", "vm.loadavg"]).stdout.toString().trim();
    let layerDone: number | null = null;
    const t0 = performance.now();
    const result = await reelRender.run(job!, {
      db,
      storage,
      log: () => {},
      youtube: null,
      transcriber: null as never,
      aligner: null as never,
      ai: async () => null,
      step: async (_k, _s, detail) => {
        // The first ffmpeg progress line ("n%") marks the end of the caption layer.
        if (layerDone == null && detail && /%$/.test(detail)) layerDone = performance.now();
      },
      signal: new AbortController().signal,
    });
    const total = (performance.now() - t0) / 1000;
    const key = (result as { key: string }).key;
    await copyFile(storage.pathFor(key), join(outDir, `${v.name}.mp4`));
    times[v.name] = {
      renderer: v.renderer,
      style: v.style ?? null,
      totalSeconds: +total.toFixed(1),
      layerSeconds: v.renderer === "remotion" && layerDone ? +((layerDone - t0) / 1000).toFixed(1) : null,
      loadBefore: load,
    };
    console.log(v.name, JSON.stringify(times[v.name]));
    await writeFile(timesPath, `${JSON.stringify(times, null, 2)}\n`);
  }
} finally {
  await rm(media, { recursive: true, force: true });
  await tdb.drop();
}
