import { churchSettings, clips, type Db, sermons } from "@studio/db";
import { BRANDING_RULES, type CaptionPreview, cropWidth, SaveBrandingInput, SaveClipLookInput, SaveSpeakerInput } from "@studio/shared";
import { eq } from "drizzle-orm";
import { readdir } from "node:fs/promises";
import { dirname } from "node:path";
import { churchWithSettings, ensureSettings, styledLines, toChurchBranding, toClipLook } from "../clips/caption-look.ts";
import { parseRate } from "../clips/remotion-captions.ts";
import { error, json, readJson } from "../http.ts";
import { enqueueReel } from "../jobs/handlers/make-clips.ts";
import { plainPreviewArgs, probe, run } from "../media/ffmpeg.ts";
import { serveFile } from "../media/serve.ts";
import { churchDir, type MediaStorage, sermonKey } from "../media/storage.ts";
import { toClipSummary } from "./publishing.ts";
import { readCapped } from "./thumbnail.ts";

/**
 * Caption styles and church branding (spec: caption styles and branding): the style picker's preview and Save, the
 * per-sermon speaker, and Settings > Branding with its logo upload.
 */

export interface CaptionStyleDeps {
  db: Db;
  storage: MediaStorage;
}

// ── A clip's look ──

/**
 * `PUT /api/clips/:id/look`: Use for this clip only (`scope: "clip"`) or Set as church default (`"church"`, which also
 * gives this clip the look; clips already made keep theirs). The clip re-renders when its look changed. Guarded by
 * `captionRevision`, so a stale tab can't overwrite a newer change.
 */
export async function saveClipLook(db: Db, clipId: string, req: Request): Promise<Response> {
  const input = await readJson(req, SaveClipLookInput);
  if (!input.ok) return input.response;
  const d = input.data;
  const reference = d.scripture.reference || null;
  if (d.scripture.display !== "off" && !reference) return error(422, "Add the scripture reference, or set Scripture to Off.");
  return db.transaction(async (tx) => {
    const [c] = await tx.select().from(clips).where(eq(clips.id, clipId)).for("update");
    if (!c) return error(404, "clip not found");
    if (c.captionRevision !== d.captionRevision) return error(409, "The clip changed since this page loaded. Reload and try again.");
    const [s] = await tx.select({ editRevision: sermons.editRevision, churchId: sermons.churchId }).from(sermons).where(eq(sermons.id, c.sermonId));
    if (s?.editRevision !== c.editRevision) return error(409, "This clip was cut from an earlier edit of the sermon. Make clips again to change its style.");
    if (d.scope === "church") {
      await ensureSettings(tx, s.churchId);
      await tx.update(churchSettings).set({ captionStyle: d.style, captionShowTitle: d.showTitle }).where(eq(churchSettings.churchId, s.churchId));
    }
    const next = {
      captionStyle: d.style,
      showTitle: d.showTitle,
      scriptureDisplay: d.scripture.display,
      scriptureReference: reference,
      scriptureText: d.scripture.text || null,
    };
    const same = (k: keyof typeof next) => c[k] === next[k];
    // What reaches the screen: a reference kept while Scripture is off is saved without a render.
    const onScreen = same("captionStyle") && same("showTitle") && same("scriptureDisplay") && (next.scriptureDisplay === "off" || (same("scriptureReference") && same("scriptureText")));
    if (onScreen) {
      if ((Object.keys(next) as (keyof typeof next)[]).every(same)) return json(toClipSummary(c));
      const [row] = await tx.update(clips).set(next).where(eq(clips.id, c.id)).returning();
      return json(toClipSummary(row!));
    }
    const [row] = await tx
      .update(clips)
      .set({ ...next, captionRevision: c.captionRevision + 1, status: "pending", lastError: null, handEditedAt: new Date() })
      .where(eq(clips.id, c.id))
      .returning();
    await enqueueReel(tx, row!);
    return json(toClipSummary(row!), { status: 202 });
  });
}

/** Source frame rates by master key: probing once per master is enough. */
const fpsCache = new Map<string, number>();

/**
 * `GET /api/clips/:id/caption-preview`: what the picker plays every style with, in the browser and with no render:
 * the clip without captions, its caption lines as the render draws them, and today's branding and choices.
 */
export async function captionPreview(deps: CaptionStyleDeps, clipId: string): Promise<Response> {
  const [c] = await deps.db.select().from(clips).where(eq(clips.id, clipId));
  if (!c) return error(404, "clip not found");
  const [s] = await deps.db.select().from(sermons).where(eq(sermons.id, c.sermonId));
  if (!s?.masterStorageKey || s.editRevision !== c.editRevision) return error(409, "This clip was cut from an earlier edit of the sermon.");
  if (!c.framing) return error(409, "The preview is ready once the clip has rendered.");
  let fps = fpsCache.get(s.masterStorageKey);
  if (fps == null) {
    fps = parseRate((await probe(deps.storage.pathFor(s.masterStorageKey))).video?.fps);
    fpsCache.set(s.masterStorageKey, fps);
  }
  const branding = (await toChurchBranding(deps.db, s.churchId))!;
  const body: CaptionPreview = {
    clipId: c.id,
    plainUrl: `/api/clips/${c.id}/plain.mp4?v=${plainVersion(c)}`,
    fps,
    durationSeconds: c.endSeconds - c.startSeconds,
    lines: await styledLines(deps.storage, c, s),
    title: c.title,
    shortTitle: toClipLook(c).shortTitle,
    sermonSpeaker: s.preacher,
    churchSpeaker: branding.speakerName,
    branding,
    look: toClipLook(c),
  };
  return json(body);
}

/** Changes whenever the plain preview's picture would: the edit, the window, the framing. */
const plainVersion = (c: { editRevision: number; startSeconds: number; endSeconds: number; framing: string | null; cropX: number | null }) =>
  `r${c.editRevision}-${c.startSeconds.toFixed(3)}-${c.endSeconds.toFixed(3)}-${c.framing}${c.cropX ?? ""}`;

/** Plain previews being made, by key: two tiles asking at once share one ffmpeg run. */
const making = new Map<string, Promise<void>>();

/**
 * `GET /api/clips/:id/plain.mp4`: the clip with no captions, same window and framing as its render, at half size.
 * Made on first ask (a few seconds), then kept with the sermon's files; a trim or a new edit makes a new one.
 */
export async function plainClip(deps: CaptionStyleDeps, clipId: string, req: Request): Promise<Response> {
  const [c] = await deps.db.select().from(clips).where(eq(clips.id, clipId));
  if (!c) return error(404, "clip not found");
  const [s] = await deps.db.select().from(sermons).where(eq(sermons.id, c.sermonId));
  if (!s?.masterStorageKey || s.editRevision !== c.editRevision || !c.framing) return error(409, "There's no preview for this clip.");
  const key = sermonKey(s.churchId, s.id, `previews/${c.id}-${plainVersion(c)}.mp4`);
  if (!(await deps.storage.exists(key))) {
    let job = making.get(key);
    if (!job) {
      const master = deps.storage.pathFor(s.masterStorageKey);
      job = (async () => {
        const source = (await probe(master)).video;
        if (!source) throw new Error("the edited sermon has no video track");
        const frame = c.framing === "crop" && c.cropX != null ? { framing: "crop" as const, x: c.cropX, width: cropWidth(source.width, source.height), height: source.height } : { framing: "fit" as const };
        const tmp = `${key}.part.mp4`;
        await run("ffmpeg", plainPreviewArgs({ input: master, output: await deps.storage.prepareWrite(tmp), startSeconds: c.startSeconds, endSeconds: c.endSeconds, frame }));
        await deps.storage.move(tmp, key);
        // Older previews of this clip (before a trim) are no longer needed.
        const dir = dirname(deps.storage.pathFor(key));
        for (const f of await readdir(dir)) {
          if (f.startsWith(`${c.id}-`) && !key.endsWith(f)) await deps.storage.remove(`${dirname(key)}/${f}`);
        }
      })().finally(() => making.delete(key));
      making.set(key, job);
    }
    await job;
  }
  return serveFile(deps.storage.file(key), req, { "cache-control": "private, max-age=86400" });
}

/** `PUT /api/sermons/:id/speaker`: the speaker name on this sermon's clips (its preacher); empty uses the church's. */
export async function saveSpeaker(db: Db, sermonId: string, req: Request): Promise<Response> {
  const input = await readJson(req, SaveSpeakerInput);
  if (!input.ok) return input.response;
  const [s] = await db.update(sermons).set({ preacher: input.data.speaker }).where(eq(sermons.id, sermonId)).returning({ preacher: sermons.preacher });
  return s ? json({ speaker: s.preacher }) : error(404, "sermon not found");
}

// ── Branding ──

/** `GET /api/churches/:id/branding`. */
export async function getBranding(db: Db, churchId: string): Promise<Response> {
  const b = await toChurchBranding(db, churchId);
  return b ? json(b) : error(404, "church not found");
}

/** `PUT /api/churches/:id/branding`: colours, font, logo on or off, speaker name. New and re-rendered clips use them. */
export async function saveBranding(db: Db, churchId: string, req: Request): Promise<Response> {
  const input = await readJson(req, SaveBrandingInput);
  if (!input.ok) return input.response;
  if (!(await churchWithSettings(db, churchId))) return error(404, "church not found");
  await ensureSettings(db, churchId);
  const d = input.data;
  await db
    .update(churchSettings)
    .set({ brandColors: d.colors, brandFont: d.font, speakerName: d.speakerName, brandLogoOn: d.logoOn })
    .where(eq(churchSettings.churchId, churchId));
  return getBranding(db, churchId);
}

const MB = `${Math.round(BRANDING_RULES.logoMaxBytes / 1024 / 1024)} MB`;

/**
 * `PUT /api/churches/:id/branding/logo`: a PNG logo (body). Kept in local media storage, scaled to fit
 * `BRANDING_RULES.logoMaxPx` with its transparency, and turned on. The render reads it from disk, never over http.
 */
export async function uploadLogo(deps: CaptionStyleDeps, churchId: string, req: Request): Promise<Response> {
  if (!(await churchWithSettings(deps.db, churchId))) return error(404, "church not found");
  const type = (req.headers.get("content-type") ?? "").split(";")[0]!.trim();
  if (type !== "image/png") return error(415, "Use a PNG logo, ideally with a transparent background.");
  const tooBig = () => error(413, `The logo is over ${MB}. Use a smaller PNG.`);
  if (Number(req.headers.get("content-length") ?? 0) > BRANDING_RULES.logoMaxBytes) return tooBig();
  const bytes = await readCapped(req.body, BRANDING_RULES.logoMaxBytes);
  if (!bytes) return tooBig();
  if (bytes.byteLength === 0) return error(400, "The logo file is empty.");
  const dir = `${churchDir(churchId)}/brand`;
  const upload = `${dir}/upload-${crypto.randomUUID()}.png`;
  const key = `${dir}/logo-${crypto.randomUUID()}.png`;
  await deps.storage.write(upload, bytes);
  try {
    let codec = "";
    try {
      const out = JSON.parse((await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=codec_name", "-of", "json", deps.storage.pathFor(upload)])).stdout) as {
        streams?: { codec_name?: string }[];
      };
      codec = out.streams?.[0]?.codec_name ?? "";
    } catch {
      // not an image ffprobe can read
    }
    if (codec !== "png") return error(422, "That file isn't a PNG image Studio can read.");
    const px = BRANDING_RULES.logoMaxPx;
    try {
      await run("ffmpeg", [
        "-y", "-i", deps.storage.pathFor(upload),
        "-vf", `scale=w='min(${px},iw)':h='min(${px},ih)':force_original_aspect_ratio=decrease:flags=lanczos,format=rgba`,
        "-frames:v", "1", "-update", "1",
        await deps.storage.prepareWrite(key),
      ]);
    } catch {
      await deps.storage.remove(key);
      return error(422, "That file isn't a PNG image Studio can read.");
    }
  } finally {
    await deps.storage.remove(upload);
  }
  await ensureSettings(deps.db, churchId);
  const [old] = await deps.db.select({ key: churchSettings.brandLogoKey }).from(churchSettings).where(eq(churchSettings.churchId, churchId));
  await deps.db.update(churchSettings).set({ brandLogoKey: key, brandLogoOn: true }).where(eq(churchSettings.churchId, churchId));
  if (old?.key && old.key !== key) await deps.storage.remove(old.key);
  return getBranding(deps.db, churchId);
}

/** `DELETE /api/churches/:id/branding/logo`: no logo on clips rendered from now on. */
export async function removeLogo(deps: CaptionStyleDeps, churchId: string): Promise<Response> {
  const [old] = await deps.db.select({ key: churchSettings.brandLogoKey }).from(churchSettings).where(eq(churchSettings.churchId, churchId));
  await deps.db.update(churchSettings).set({ brandLogoKey: null, brandLogoOn: false }).where(eq(churchSettings.churchId, churchId));
  if (old?.key) await deps.storage.remove(old.key);
  return getBranding(deps.db, churchId);
}
