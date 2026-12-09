/**
 * Caption styles and church branding (spec: caption styles and branding, criteria 1–8), through the HTTP routes and the
 * real worker on a throwaway Postgres and a temp media folder. The transcriber and the language model are stand-ins
 * (no paid calls); reel renders are stubbed to "ready" here (the real Remotion render with branding is covered by
 * reel-render-remotion.integration and the PR's proof).
 */
import { afterAll, describe, expect, test } from "bun:test";
import { churches, churchSettings, clips, processingJobs, sermons } from "@studio/db";
import { createTestDatabase } from "@studio/db/testing";
import { BRANDING_RULES, type CaptionPreview, type ChurchBranding, type ClipSummary, type LogoUpload, type SermonDetail } from "@studio/shared";
import { eq, sql } from "drizzle-orm";
import { mkdtemp, readdir, rm } from "node:fs/promises";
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
import { probe, run } from "../src/media/ffmpeg.ts";
import { createLocalStorage, sermonKey } from "../src/media/storage.ts";

const tdb = await createTestDatabase();
const hasFfmpeg = Bun.which("ffmpeg") !== null;
const mediaDir = await mkdtemp(join(tmpdir(), "studio-capstyles-"));
afterAll(async () => {
  await tdb?.drop();
  await rm(mediaDir, { recursive: true, force: true });
});

const SENTENCES = ["Micah tells us what God wants from you.", "He has told you what is good.", "Do justice, love mercy, and walk humbly.", "You were never meant to carry this alone."];

/** Hears the sentences over and over, a word every 0.4 s. */
function fakeTranscriber(): Transcriber {
  return {
    name: "test transcriber",
    async transcribe(_wav, range) {
      const out: TranscriptSegment[] = [];
      let t = range.startSeconds + 1;
      let i = 0;
      while (t < range.endSeconds - 3) {
        for (const w of SENTENCES[i++ % SENTENCES.length]!.split(" ")) {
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

/** The judge picks 3 moments of 32+ s; the copywriter answers each clip with an overlay title and a scripture suggestion. */
function fakeModel(): AiBackend {
  const usage = { model: "test-model-1", inputTokens: 10, outputTokens: 10, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 0 };
  return {
    name: "test model",
    async complete({ system, prompt }) {
      if (system === JUDGE_RUBRIC) {
        const s = [...prompt.matchAll(/^\[(\d+)\] ([\d.]+)-([\d.]+) /gm)].map((m) => ({ start: Number(m[2]), end: Number(m[3]) }));
        const out: Record<string, unknown>[] = [];
        let i = 0;
        for (let j = 0; j < s.length && out.length < 3; j++) {
          if (s[j]!.end - s[i]!.start < 32) continue;
          out.push({ firstSentence: i, lastSentence: j, standalone: 4, punch: 4, hook: 4, ending: 4, noDanglingReferences: 4, reason: "A full thought.", title: `Pick ${out.length + 1}` });
          i = j += 2;
        }
        return { output: { clips: out }, usage };
      }
      expect(system).toBe(CLIP_COPY_SYSTEM);
      const ids = [...prompt.matchAll(/<clip id="([^"]+)"/g)].map((m) => m[1]!);
      return {
        output: {
          clips: ids.map((id, i) => ({
            id,
            title: `What God wants from you, part ${i + 1}`,
            caption: "Justice, mercy, humility.",
            hashtags: ["faith", "#Micah", "#church"],
            corrections: [],
            overlayTitle: "What God Wants",
            scripture: { reference: "Micah 6:8", text: "do justice, love mercy, and walk humbly" },
          })),
        },
        usage,
      };
    },
  };
}

const BASE = "http://studio.test";

describe.skipIf(!tdb || !hasFfmpeg)("caption styles and branding (throwaway Postgres)", () => {
  const db = tdb!.db;
  const storage = createLocalStorage(mediaDir, BASE);
  const transcriber = async () => fakeTranscriber();
  const app = createApp({ db, storage, publicBaseUrl: BASE, version: "test", youtube: null, transcriber });
  const call = (path: string, init?: RequestInit) => app(new Request(`${BASE}${path}`, init));
  const send = (method: string, path: string, body: unknown) => call(path, { method, body: JSON.stringify(body) });
  const testHandlers: JobHandlers = {
    ...handlers,
    reel_render: {
      async run(job) {
        await db.update(clips).set({ status: "ready", framing: "crop", cropX: 40 }).where(eq(clips.id, job.clipId!));
        return {};
      },
    },
  };
  const work = async () => {
    while (await runOnce(db, storage, testHandlers, "test-worker", { youtube: null, transcriber, aligner: async () => null, ai: async () => fakeModel() }));
  };
  const reelJobs = async (clipId: string) => (await db.select().from(processingJobs).where(eq(processingJobs.clipId, clipId))).filter((j) => j.kind === "reel_render").length;

  const church = async (slug: string) => {
    const [c] = await db.insert(churches).values({ name: "Grace Church", slug }).returning();
    await db.insert(churchSettings).values({ churchId: c!.id });
    return c!;
  };
  /** An already-edited sermon (synthetic master), clips made through Make clips. */
  const sermonWithClips = async (churchId: string) => {
    const [s] = await db.insert(sermons).values({ churchId, title: "Who Is Like the Lord?" }).returning();
    const masterKey = sermonKey(churchId, s!.id, "master-r1.mp4");
    await run("ffmpeg", [
      "-y", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=10", "-f", "lavfi", "-i", "sine=frequency=220:sample_rate=16000",
      "-t", "240", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-shortest", await storage.prepareWrite(masterKey),
    ]);
    await db.update(sermons).set({ status: "ready", editRevision: 1, masterStorageKey: masterKey, durationSeconds: 240 }).where(eq(sermons.id, s!.id));
    expect((await send("POST", `/api/sermons/${s!.id}/clips`, { editRevision: 1 })).status).toBe(202);
    await work();
    const d = (await (await call(`/api/sermons/${s!.id}`)).json()) as SermonDetail;
    return { id: s!.id, clips: d.publishing.clips.clips };
  };
  const look = (c: ClipSummary, o: Partial<{ scope: "clip" | "church"; style: string; showTitle: boolean | null; placement: string; scripture: unknown; captionRevision: number }>) =>
    send("PUT", `/api/clips/${c.id}/look`, {
      captionRevision: o.captionRevision ?? c.captionRevision,
      scope: o.scope ?? "clip",
      style: o.style ?? "CaptionsOnly",
      showTitle: o.showTitle ?? null,
      placement: o.placement ?? "center",
      scripture: o.scripture ?? { display: "off", reference: null, text: null },
    });
  /** The picker's Save with the clip's look unchanged and a new sermon speaker (what the speaker field sends). */
  const saveSpeaker = (c: ClipSummary, speaker: string | null, captionRevision = c.captionRevision) =>
    send("PUT", `/api/clips/${c.id}/look`, { captionRevision, scope: "clip", style: c.look.style, showTitle: c.look.showTitle, placement: c.look.placement ?? "center", scripture: c.look.scripture, sermonSpeaker: speaker });
  const speakerOverride = async (sermonId: string) => (await db.select({ s: sermons.speakerOverride }).from(sermons).where(eq(sermons.id, sermonId)))[0]!.s;

  test(
    "AC:church-default AC:clip-only-style Set as church default changes only new clips (and this one); Use for this clip only leaves the church default",
    async () => {
      const ch = await church("styles-default");
      const first = await sermonWithClips(ch.id);
      expect(first.clips.length).toBeGreaterThanOrEqual(2);
      const [a, b] = first.clips;
      // No style picked yet: new clips start as Captions only, with the AI's overlay title and scripture (off).
      expect(a!.look).toEqual({ style: "CaptionsOnly", showTitle: null, placement: "center", logo: { position: "topLeft", size: "small" }, highlight: "main", scripture: { display: "off", reference: "Micah 6:8", text: "do justice, love mercy, and walk humbly" }, shortTitle: "What God Wants" });

      const setDefault = await look(a!, { scope: "church", style: "Glow", showTitle: true });
      expect(setDefault.status).toBe(202);
      const aNow = (await setDefault.json()) as ClipSummary;
      expect(aNow.look.style).toBe("Glow");
      expect(aNow.status).toBe("pending");
      // A look change isn't a hand edit: Redo clips can still replace the clip.
      expect(aNow.handEdited).toBe(false);
      const [aRow] = await db.select({ handEditedAt: clips.handEditedAt }).from(clips).where(eq(clips.id, a!.id));
      expect(aRow!.handEditedAt).toBeNull();
      expect(await reelJobs(a!.id)).toBe(2);
      const branding = (await (await call(`/api/churches/${ch.id}/branding`)).json()) as ChurchBranding;
      expect({ style: branding.captionStyle, showTitle: branding.captionShowTitle }).toEqual({ style: "Glow", showTitle: true });
      // A clip already made keeps its look.
      const [bRow] = await db.select().from(clips).where(eq(clips.id, b!.id));
      expect(bRow!.captionStyle).toBe("CaptionsOnly");
      expect(await reelJobs(b!.id)).toBe(1);

      // Pop takes about twice as long to make: opt-in for one clip, never the church default.
      const popDefault = await look(b!, { scope: "church", style: "Pop" });
      expect(popDefault.status).toBe(422);
      expect(((await popDefault.json()) as { error: string }).error).toMatch(/twice as long/);
      expect((await (await call(`/api/churches/${ch.id}/branding`)).json()).captionStyle).toBe("Glow");
      expect(await reelJobs(b!.id)).toBe(1);

      // Use for this clip only: just this clip; the church default stays Glow.
      expect((await look(b!, { style: "Bold" })).status).toBe(202);
      expect((await (await call(`/api/churches/${ch.id}/branding`)).json()).captionStyle).toBe("Glow");
      // Saving the same look again changes nothing and renders nothing.
      const [bAfter] = await db.select().from(clips).where(eq(clips.id, b!.id));
      const again = await send("PUT", `/api/clips/${b!.id}/look`, { captionRevision: bAfter!.captionRevision, scope: "clip", style: "Bold", showTitle: null, placement: "center", scripture: { display: "off", reference: "Micah 6:8", text: "do justice, love mercy, and walk humbly" } });
      expect(again.status).toBe(200);
      expect(await reelJobs(b!.id)).toBe(2);

      // Every new clip from then on uses the church's style.
      const second = await sermonWithClips(ch.id);
      expect(second.clips.map((c) => [c.look.style, c.look.showTitle])).toEqual(second.clips.map(() => ["Glow", true]));
    },
    120_000,
  );

  test(
    "AC:scripture a reference is needed to show scripture; a stale tab can't overwrite a newer change; a new title re-renders a clip that shows it",
    async () => {
      const ch = await church("styles-guards");
      const { clips: made } = await sermonWithClips(ch.id);
      const c = made[0]!;
      expect((await look(c, { scripture: { display: "card", reference: " ", text: null } })).status).toBe(422);
      const ok = await look(c, { style: "Clean", scripture: { display: "card", reference: "Micah 6:8", text: "Do justly" } });
      expect(ok.status).toBe(202);
      expect(((await ok.json()) as ClipSummary).look.scripture).toEqual({ display: "card", reference: "Micah 6:8", text: "Do justly" });
      // The page's captionRevision is now stale.
      expect((await look(c, { style: "Pop" })).status).toBe(409);

      // Clean shows its title: a new title re-renders the clip. Captions only doesn't: the title is text only.
      const [clean] = await db.select().from(clips).where(eq(clips.id, c.id));
      expect((await send("PUT", `/api/clips/${c.id}/post`, { title: "A new title", socialCaption: null })).status).toBe(202);
      expect(await reelJobs(c.id)).toBe(clean!.captionRevision + 2);
      const other = made[1]!;
      expect((await send("PUT", `/api/clips/${other.id}/post`, { title: "Another title", socialCaption: null })).status).toBe(200);
      expect(await reelJobs(other.id)).toBe(1);
      // The short title was written for the old title: it no longer applies.
      const [renamed] = await db.select().from(clips).where(eq(clips.id, other.id));
      expect(renamed!.shortTitleFor).not.toBe(renamed!.title);
    },
    120_000,
  );

  test(
    "AC:placement Centered by default and copied onto new clips; a clip made before placement re-renders on its first save; a new position re-renders without marking the clip hand-edited",
    async () => {
      const ch = await church("styles-placement");
      const { clips: made } = await sermonWithClips(ch.id);
      const [a, b] = made;
      // Nothing picked anywhere: the church's is null (centred) and Make clips copies "center" onto each clip.
      expect(((await (await call(`/api/churches/${ch.id}/branding`)).json()) as ChurchBranding).captionPlacement).toBeNull();
      expect(made.map((c) => c.look.placement)).toEqual(made.map(() => "center"));
      const row = async (id: string) => (await db.select().from(clips).where(eq(clips.id, id)))[0]!;

      // A clip rendered before placement existed (migration 0017 leaves it null; its video leans left). The picker
      // shows Centered; saving that re-renders it once, and it isn't a hand edit (Redo may still replace it).
      await db.update(clips).set({ captionPlacement: null }).where(eq(clips.id, a!.id));
      const recentre = await look(a!, { placement: "center" });
      expect(recentre.status).toBe(202);
      const aNow = (await recentre.json()) as ClipSummary;
      expect([aNow.look.placement, aNow.status, aNow.handEdited]).toEqual(["center", "pending", false]);
      expect((await row(a!.id)).handEditedAt).toBeNull();
      expect(await reelJobs(a!.id)).toBe(2);
      // The same look again: stored as is, nothing renders.
      expect((await look(a!, { placement: "center", captionRevision: (await row(a!.id)).captionRevision })).status).toBe(200);
      expect(await reelJobs(a!.id)).toBe(2);

      // Leave room for app buttons: a re-render.
      expect((await look(a!, { placement: "clearButtons", captionRevision: (await row(a!.id)).captionRevision })).status).toBe(202);
      expect(await reelJobs(a!.id)).toBe(3);
      // A tab loaded before placement existed sends none: the clip keeps its own, and nothing renders.
      const oldTab = await send("PUT", `/api/clips/${a!.id}/look`, { captionRevision: (await row(a!.id)).captionRevision, scope: "clip", style: "CaptionsOnly", showTitle: null, scripture: { display: "off", reference: null, text: null } });
      expect(oldTab.status).toBe(200);
      expect((await row(a!.id)).captionPlacement).toBe("clearButtons");
      expect(await reelJobs(a!.id)).toBe(3);

      // Branding sets the church's placement (a Save that leaves it out keeps it). Like the style, clips already made
      // keep theirs: b stays centred and isn't re-rendered; the next clips start with it.
      const body = { colors: [], font: null, logoOn: false, speakerName: null };
      expect(await (await send("PUT", `/api/churches/${ch.id}/branding`, { ...body, captionPlacement: "clearButtons" })).json()).toMatchObject({ captionPlacement: "clearButtons" });
      expect(await (await send("PUT", `/api/churches/${ch.id}/branding`, body)).json()).toMatchObject({ captionPlacement: "clearButtons" });
      expect([(await row(b!.id)).captionPlacement, await reelJobs(b!.id)]).toEqual(["center", 1]);
      const next = await sermonWithClips(ch.id);
      expect(next.clips.map((c) => c.look.placement)).toEqual(next.clips.map(() => "clearButtons"));

      // A pre-placement clip after the church's changed: it previews the church's (Leave room), and saving that same
      // choice still renders it, so its video matches the preview.
      await db.update(clips).set({ captionPlacement: null }).where(eq(clips.id, b!.id));
      const pv = (await (await call(`/api/clips/${b!.id}/caption-preview`)).json()) as CaptionPreview;
      expect(pv.branding.captionPlacement).toBe("clearButtons");
      expect((await look(b!, { placement: "clearButtons" })).status).toBe(202);
      expect(await reelJobs(b!.id)).toBe(2);

      // Set as church default carries the picker's placement too.
      expect((await look(b!, { scope: "church", placement: "center", captionRevision: (await row(b!.id)).captionRevision })).status).toBe(202);
      expect(((await (await call(`/api/churches/${ch.id}/branding`)).json()) as ChurchBranding).captionPlacement).toBe("center");
    },
    180_000,
  );

  test(
    "AC:logo-stamp logo position and size: Branding saves them without re-rendering any clip; Make clips copies them; a clip's Save keeps its own, and a clip made before them takes the church's once",
    async () => {
      const ch = await church("styles-logo");
      const { clips: made } = await sermonWithClips(ch.id);
      const [a, b] = made;
      const row = async (id: string) => (await db.select().from(clips).where(eq(clips.id, id)))[0]!;
      // Nothing picked: the church's are null, and new clips start top left and small (the look clips had before).
      expect(await (await call(`/api/churches/${ch.id}/branding`)).json()).toMatchObject({ logoPosition: null, logoSize: null });
      expect(made.map((c) => c.look.logo)).toEqual(made.map(() => ({ position: "topLeft", size: "small" })));

      const body = { colors: [], font: null, logoOn: false, speakerName: null };
      expect((await send("PUT", `/api/churches/${ch.id}/branding`, { ...body, logoPosition: "middle" })).status).toBe(422);
      expect((await send("PUT", `/api/churches/${ch.id}/branding`, { ...body, logoSize: "huge" })).status).toBe(422);
      const saved = await send("PUT", `/api/churches/${ch.id}/branding`, { ...body, logoPosition: "bottomRight", logoSize: "large" });
      expect(await saved.json()).toMatchObject({ logoPosition: "bottomRight", logoSize: "large" });
      // A Save that leaves them out (a tab from before) keeps them.
      expect(await (await send("PUT", `/api/churches/${ch.id}/branding`, body)).json()).toMatchObject({ logoPosition: "bottomRight", logoSize: "large" });
      // Clips already made keep theirs: nothing re-renders and nothing is marked hand-edited.
      for (const c of [a!, b!]) {
        const r = await row(c.id);
        expect([r.logoPosition, r.logoSize, r.handEditedAt, await reelJobs(c.id)]).toEqual(["topLeft", "small", null, 1]);
      }
      // The next clips start with the church's.
      const next = await sermonWithClips(ch.id);
      expect(next.clips.map((c) => c.look.logo)).toEqual(next.clips.map(() => ({ position: "bottomRight", size: "large" })));

      // The picker's Save keeps the clip's own (Branding owns them): the same look stores nothing and renders nothing.
      expect((await look(a!, {})).status).toBe(200);
      expect([(await row(a!.id)).logoPosition, await reelJobs(a!.id)]).toEqual(["topLeft", 1]);

      // A clip made before logo options existed (migration 0018 leaves them null) follows the church's. With no logo
      // shown, its first Save stamps the church's and renders nothing.
      await db.update(clips).set({ logoPosition: null, logoSize: null }).where(eq(clips.id, b!.id));
      expect((await look(b!, {})).status).toBe(200);
      expect([(await row(b!.id)).logoPosition, (await row(b!.id)).logoSize, await reelJobs(b!.id)]).toEqual(["bottomRight", "large", 1]);
      // With the logo shown, that first Save re-renders it once (its video had the old logo sizing), not as a hand edit.
      await db.update(churchSettings).set({ brandLogoKey: `churches/${ch.id}/brand/logo-test.png`, brandLogoOn: true }).where(eq(churchSettings.churchId, ch.id));
      await db.update(clips).set({ logoPosition: null, logoSize: null }).where(eq(clips.id, b!.id));
      const pv = (await (await call(`/api/clips/${b!.id}/caption-preview`)).json()) as CaptionPreview;
      expect([pv.look.logo, pv.branding.logoPosition, pv.branding.logoSize]).toEqual([{ position: null, size: null }, "bottomRight", "large"]);
      const first = await look(b!, { captionRevision: (await row(b!.id)).captionRevision });
      expect(first.status).toBe(202);
      expect(((await first.json()) as ClipSummary).look.logo).toEqual({ position: "bottomRight", size: "large" });
      expect([(await row(b!.id)).handEditedAt, await reelJobs(b!.id)]).toEqual([null, 2]);
      // Saved again unchanged: nothing renders.
      expect((await look(b!, { captionRevision: (await row(b!.id)).captionRevision })).status).toBe(200);
      expect(await reelJobs(b!.id)).toBe(2);
    },
    180_000,
  );

  test(
    "AC:highlight the highlight colour: Branding saves it without re-rendering any clip; Make clips copies it; the picker keeps the clip's own",
    async () => {
      const ch = await church("styles-highlight");
      const { clips: made } = await sermonWithClips(ch.id);
      const a = made[0]!;
      const row = async (id: string) => (await db.select().from(clips).where(eq(clips.id, id)))[0]!;
      expect(await (await call(`/api/churches/${ch.id}/branding`)).json()).toMatchObject({ highlightColor: null });
      expect(made.map((c) => c.look.highlight)).toEqual(made.map(() => "main"));

      const body = { colors: ["#1a1c25", "#ff5231"], font: null, logoOn: false, speakerName: null };
      expect((await send("PUT", `/api/churches/${ch.id}/branding`, { ...body, highlightColor: "orange" })).status).toBe(422);
      expect(await (await send("PUT", `/api/churches/${ch.id}/branding`, { ...body, highlightColor: "#FF5231" })).json()).toMatchObject({ highlightColor: "#ff5231" });
      expect(await (await send("PUT", `/api/churches/${ch.id}/branding`, body)).json()).toMatchObject({ highlightColor: "#ff5231" });
      // Clips already made keep theirs: nothing renders, nothing is a hand edit.
      expect([(await row(a.id)).highlightColor, (await row(a.id)).handEditedAt, await reelJobs(a.id)]).toEqual(["main", null, 1]);
      const pv = (await (await call(`/api/clips/${a.id}/caption-preview`)).json()) as CaptionPreview;
      expect([pv.look.highlight, pv.branding.highlightColor]).toEqual(["main", "#ff5231"]);
      // New clips start with it.
      const next = await sermonWithClips(ch.id);
      expect(next.clips.map((c) => c.look.highlight)).toEqual(next.clips.map(() => "#ff5231"));
      // The picker's Save keeps the clip's own.
      expect((await look(a, {})).status).toBe(200);
      expect([(await row(a.id)).highlightColor, await reelJobs(a.id)]).toEqual(["main", 1]);
      // A clip made before highlights existed takes the church's on its first Save, and renders once for it.
      await db.update(clips).set({ highlightColor: null }).where(eq(clips.id, a.id));
      expect((await look(a, { captionRevision: (await row(a.id)).captionRevision })).status).toBe(202);
      expect([(await row(a.id)).highlightColor, (await row(a.id)).handEditedAt, await reelJobs(a.id)]).toEqual(["#ff5231", null, 2]);
      // A brand colour is kept by its role, so editing that colour later moves the highlight with it.
      expect(await (await send("PUT", `/api/churches/${ch.id}/branding`, { ...body, highlightColor: "second" })).json()).toMatchObject({ highlightColor: "second" });
      expect((await send("PUT", `/api/churches/${ch.id}/branding`, { ...body, highlightColor: "fourth" })).status).toBe(422);
      expect(await (await send("PUT", `/api/churches/${ch.id}/branding`, { ...body, highlightColor: "main" })).json()).toMatchObject({ highlightColor: "main" });
      // The database refuses anything else, whatever writes it.
      const refused = await db
        .update(churchSettings)
        .set({ highlightColor: "orange" })
        .where(eq(churchSettings.churchId, ch.id))
        .then(() => null, (err: { cause?: { constraint_name?: string } }) => err.cause?.constraint_name);
      expect(refused).toBe("church_settings_highlight_color_check");
    },
    180_000,
  );

  test(
    "AC:branding AC:speaker-name branding saves colours, font, speaker and a PNG logo kept in local storage; the preview carries it all and plays the clip without captions",
    async () => {
      const ch = await church("styles-branding");
      const { id: sermonId, clips: made } = await sermonWithClips(ch.id);
      const empty = (await (await call(`/api/churches/${ch.id}/branding`)).json()) as ChurchBranding;
      expect(empty).toMatchObject({ colors: [], font: null, logoUrl: null, logoOn: false, speakerName: null, captionStyle: null });
      expect(empty.previewClipId).not.toBeNull();

      expect((await send("PUT", `/api/churches/${ch.id}/branding`, { colors: ["red"], font: null, logoOn: false, speakerName: null })).status).toBe(422);
      expect((await send("PUT", `/api/churches/${ch.id}/branding`, { colors: ["#1", "#2", "#3", "#4"], font: null, logoOn: false, speakerName: null })).status).toBe(422);
      const saved = await send("PUT", `/api/churches/${ch.id}/branding`, { colors: ["#1D4ED8", "#f59e0b"], font: "Poppins", logoOn: false, speakerName: "  Pastor Ben  " });
      expect(saved.status).toBe(200);
      expect(await saved.json()).toMatchObject({ colors: ["#1d4ed8", "#f59e0b"], font: "Poppins", speakerName: "Pastor Ben" });

      // Logo: PNG only, validated, scaled down, stored under the church. Staged until Save (criterion 5).
      const png = join(mediaDir, "logo.png");
      await run("ffmpeg", ["-y", "-f", "lavfi", "-i", "color=c=white@0.0:s=1200x400,format=rgba,drawbox=x=100:y=100:w=1000:h=200:color=white:t=fill", "-frames:v", "1", png]);
      const put = (body: BodyInit, type: string, query = "") => call(`/api/churches/${ch.id}/branding/logo${query}`, { method: "PUT", headers: { "content-type": type }, body });
      expect((await put("not a png", "image/jpeg")).status).toBe(415);
      expect((await put("not a png", "image/png")).status).toBe(422);
      // Capped by pixels as well as bytes: a tiny file that decodes to a huge image is refused before ffmpeg reads it.
      const huge = join(mediaDir, "huge.png");
      await run("ffmpeg", ["-y", "-f", "lavfi", "-i", "color=c=black:s=4001x16", "-frames:v", "1", huge]);
      expect((await Bun.file(huge).arrayBuffer()).byteLength).toBeLessThan(BRANDING_RULES.logoMaxBytes);
      const tooWide = await put(Bun.file(huge), "image/png");
      expect(tooWide.status).toBe(413);
      expect(((await tooWide.json()) as { error: string }).error).toMatch(/4001 × 16 pixels/);
      const replaced = (await (await put(Bun.file(png), "image/png")).json()) as LogoUpload;
      // A second tab's staged upload: another tab's Save must not wipe it.
      const otherTab = (await (await put(Bun.file(png), "image/png")).json()) as LogoUpload;
      // Replaced on this page before Save: the page names its earlier upload, which goes.
      const up = await put(Bun.file(png), "image/png", `?replaces=${replaced.upload}`);
      expect(up.status).toBe(200);
      const staged = (await up.json()) as LogoUpload;
      expect(staged.logoUrl).toMatch(new RegExp(`^/media/churches/${ch.id}/brand/pending-[0-9a-f-]+\\.png$`));
      // Uploaded but not saved: the preview can show it, clips can't use it.
      expect((await call(staged.logoUrl)).status).toBe(200);
      const unsaved = (await (await call(`/api/churches/${ch.id}/branding`)).json()) as ChurchBranding;
      expect({ logoUrl: unsaved.logoUrl, logoOn: unsaved.logoOn }).toEqual({ logoUrl: null, logoOn: false });
      const [settingsBefore] = await db.select().from(churchSettings).where(eq(churchSettings.churchId, ch.id));
      expect({ key: settingsBefore!.brandLogoKey, on: settingsBefore!.brandLogoOn }).toEqual({ key: null, on: false });
      const brandingNow = { colors: ["#1d4ed8", "#f59e0b"], font: "Poppins", speakerName: "Pastor Ben" };
      expect((await send("PUT", `/api/churches/${ch.id}/branding`, { ...brandingNow, logo: { upload: crypto.randomUUID() }, logoOn: true })).status).toBe(422);
      // Save: the staged logo becomes the church's; the upload it replaced is removed.
      const committed = await send("PUT", `/api/churches/${ch.id}/branding`, { ...brandingNow, logo: { upload: staged.upload }, logoOn: true });
      expect(committed.status).toBe(200);
      const withLogo = (await committed.json()) as ChurchBranding;
      expect(withLogo.logoOn).toBe(true);
      expect(withLogo.logoUrl).toMatch(new RegExp(`^/media/churches/${ch.id}/brand/logo-[0-9a-f-]+\\.png$`));
      expect((await call(staged.logoUrl)).status).toBe(404);
      expect((await call(replaced.logoUrl)).status).toBe(404);
      expect((await call(otherTab.logoUrl)).status).toBe(200);
      // The other tab can still save its logo.
      const second = await send("PUT", `/api/churches/${ch.id}/branding`, { ...brandingNow, logo: { upload: otherTab.upload }, logoOn: true });
      expect(second.status).toBe(200);
      const fromOtherTab = (await second.json()) as ChurchBranding;
      expect(fromOtherTab.logoUrl).not.toBe(withLogo.logoUrl);
      expect((await call(withLogo.logoUrl!)).status).toBe(404);
      const served = await call(fromOtherTab.logoUrl!);
      expect(served.status).toBe(200);
      const stored = join(mediaDir, "logo-check.png");
      await Bun.write(stored, await served.arrayBuffer());
      const meta = await probe(stored);
      expect([meta.video?.width, meta.video?.height]).toEqual([600, 200]);

      // The sermon's own speaker overrides the church's, without touching its preacher (the podcast and YouTube copy).
      await db.update(sermons).set({ preacher: "Rev. Sam Doe" }).where(eq(sermons.id, sermonId));
      const preacher = async () => (await db.select({ p: sermons.preacher }).from(sermons).where(eq(sermons.id, sermonId)))[0]!.p;
      // A stale tab's Save gets a 409 and changes nothing, the speaker included (it saves in the look's transaction).
      expect((await saveSpeaker(made[0]!, "Pastor Ana", made[0]!.captionRevision + 1)).status).toBe(409);
      expect(await speakerOverride(sermonId)).toBeNull();
      const named = await saveSpeaker(made[0]!, "  Pastor Ana  ");
      expect(named.status).toBe(200);
      expect(await speakerOverride(sermonId)).toBe("Pastor Ana");
      expect(await reelJobs(made[0]!.id)).toBe(1);
      expect(await preacher()).toBe("Rev. Sam Doe");
      const pv = (await (await call(`/api/clips/${made[0]!.id}/caption-preview`)).json()) as CaptionPreview;
      expect(pv).toMatchObject({ sermonSpeaker: "Pastor Ana", churchSpeaker: "Pastor Ben", title: made[0]!.title });
      expect(pv.branding.logoUrl).toBe(fromOtherTab.logoUrl);
      expect(pv.lines.length).toBeGreaterThan(0);
      expect(pv.fps).toBe(10);
      // Cleared: the church's name is used again, and the preacher still stays.
      expect((await saveSpeaker(made[0]!, "  ")).status).toBe(200);
      expect(await speakerOverride(sermonId)).toBeNull();
      expect(await preacher()).toBe("Rev. Sam Doe");
      const cleared = (await (await call(`/api/clips/${made[0]!.id}/caption-preview`)).json()) as CaptionPreview;
      expect({ sermon: cleared.sermonSpeaker, church: cleared.churchSpeaker }).toEqual({ sermon: null, church: "Pastor Ben" });

      // The clip without captions, same framing, half size; made once.
      const plain = await call(pv.plainUrl);
      expect(plain.status).toBe(200);
      const plainPath = join(mediaDir, "plain.mp4");
      await Bun.write(plainPath, await plain.arrayBuffer());
      const p = await probe(plainPath);
      expect([p.video?.width, p.video?.height]).toEqual([540, 960]);
      expect(Math.abs(p.durationSeconds - pv.durationSeconds)).toBeLessThan(0.3);
      expect((await call(pv.plainUrl, { headers: { range: "bytes=0-99" } })).status).toBe(206);

      // Logo removed on Save: nothing stays on disk.
      const removed = (await (await send("PUT", `/api/churches/${ch.id}/branding`, { ...brandingNow, logo: "remove", logoOn: true })).json()) as ChurchBranding;
      expect(removed).toMatchObject({ logoUrl: null, logoOn: false });
      expect((await call(fromOtherTab.logoUrl!)).status).toBe(404);

      // A Save whose database write fails leaves no logo file behind, and the upload stays staged for a retry.
      const retry = (await (await put(Bun.file(png), "image/png")).json()) as LogoUpload;
      await db.execute(sql`CREATE FUNCTION fail_branding() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'branding write failed'; END $$`);
      await db.execute(sql`CREATE TRIGGER fail_branding BEFORE UPDATE ON church_settings FOR EACH ROW WHEN (NEW.speaker_name = 'FAIL') EXECUTE FUNCTION fail_branding()`);
      try {
        const failed = await send("PUT", `/api/churches/${ch.id}/branding`, { ...brandingNow, speakerName: "FAIL", logo: { upload: retry.upload }, logoOn: true });
        expect(failed.status).toBe(500);
      } finally {
        await db.execute(sql`DROP TRIGGER fail_branding ON church_settings`);
        await db.execute(sql`DROP FUNCTION fail_branding()`);
      }
      const brandFiles = await readdir(join(mediaDir, "churches", ch.id, "brand"));
      expect(brandFiles.filter((f) => f.startsWith("logo-"))).toEqual([]);
      expect((await call(retry.logoUrl)).status).toBe(200);
      expect((await send("PUT", `/api/churches/${ch.id}/branding`, { ...brandingNow, logo: { upload: retry.upload }, logoOn: true })).status).toBe(200);
    },
    120_000,
  );
});
