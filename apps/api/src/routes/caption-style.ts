import { churchSettings, clips, type Db, sermons } from "@studio/db";
import { BRANDING_RULES, type CaptionPreview, cropWidth, DEFAULT_LOGO_POSITION, DEFAULT_LOGO_SIZE, HIGHLIGHT_MAIN, isClipOnlyStyle, type LogoUpload, SaveBrandingInput, SaveClipLookInput } from "@studio/shared";
import { eq } from "drizzle-orm";
import { readdir, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { churchWithSettings, ensureSettings, styledLines, toChurchBranding, toClipLook } from "../clips/caption-look.ts";
import { parseRate } from "../clips/remotion-captions.ts";
import { error, json, readJson } from "../http.ts";
import { enqueueReel } from "../jobs/handlers/make-clips.ts";
import { plainPreviewArgs, probe, run } from "../media/ffmpeg.ts";
import { serveFile } from "../media/serve.ts";
import { churchDir, type MediaStorage, sermonKey } from "../media/storage.ts";
import { toClipSummary } from "./publishing.ts";
import { mediaPath } from "./sermons.ts";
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
 * gives this clip the look; clips already made keep theirs), and the sermon's speaker name when given. The clip
 * re-renders when its look changed. Guarded by `captionRevision`, so a stale tab can't overwrite a newer change.
 */
export async function saveClipLook(db: Db, clipId: string, req: Request): Promise<Response> {
  const input = await readJson(req, SaveClipLookInput);
  if (!input.ok) return input.response;
  const d = input.data;
  const reference = d.scripture.reference || null;
  if (d.scripture.display !== "off" && !reference) return error(422, "Add the scripture reference, or set Scripture to Off.");
  if (d.scope === "church" && isClipOnlyStyle(d.style)) return error(422, "This style takes about twice as long to make, so it can be used for one clip but not as the church default.");
  return db.transaction(async (tx) => {
    const [c] = await tx.select().from(clips).where(eq(clips.id, clipId)).for("update");
    if (!c) return error(404, "clip not found");
    if (c.captionRevision !== d.captionRevision) return error(409, "The clip changed since this page loaded. Reload and try again.");
    const [s] = await tx.select({ editRevision: sermons.editRevision, churchId: sermons.churchId }).from(sermons).where(eq(sermons.id, c.sermonId));
    if (s?.editRevision !== c.editRevision) return error(409, "This clip was cut from an earlier edit of the sermon. Make clips again to change its style.");
    // The sermon's speaker rides in the same transaction: a 409 above leaves it as it was. Its own column, so the
    // sermon's preacher (podcast and YouTube copy) never changes here.
    if (d.sermonSpeaker !== undefined) await tx.update(sermons).set({ speakerOverride: d.sermonSpeaker }).where(eq(sermons.id, c.sermonId));
    // Placement left out (a tab still on the page from before placement existed): the clip keeps its own.
    const placement = d.placement ?? c.captionPlacement;
    if (d.scope === "church") {
      await ensureSettings(tx, s.churchId);
      await tx.update(churchSettings).set({ captionStyle: d.style, captionShowTitle: d.showTitle, ...(placement ? { captionPlacement: placement } : {}) }).where(eq(churchSettings.churchId, s.churchId));
    }
    // The logo's position and size are Branding's, not the picker's: the clip keeps its own. A clip made before they
    // existed gets the church's now (it followed the church's until here), like placement above.
    const [church] = await tx.select({ logoPosition: churchSettings.logoPosition, logoSize: churchSettings.logoSize, highlight: churchSettings.highlightColor, logoKey: churchSettings.brandLogoKey, logoOn: churchSettings.brandLogoOn }).from(churchSettings).where(eq(churchSettings.churchId, s.churchId));
    const next = {
      captionStyle: d.style,
      showTitle: d.showTitle,
      captionPlacement: placement,
      logoPosition: c.logoPosition ?? church?.logoPosition ?? DEFAULT_LOGO_POSITION,
      logoSize: c.logoSize ?? church?.logoSize ?? DEFAULT_LOGO_SIZE,
      // The highlight is Branding's too: kept, or the church's on a clip made before it existed ("main" draws as before).
      highlightColor: c.highlightColor ?? church?.highlight ?? HIGHLIGHT_MAIN,
      scriptureDisplay: d.scripture.display,
      scriptureReference: reference,
      scriptureText: d.scripture.text || null,
    };
    const same = (k: keyof typeof next) => c[k] === next[k];
    // What reaches the screen: a reference kept while Scripture is off is saved without a render. Placement is compared
    // with the clip's own stored value, never the church's: a clip with none (made before placement existed) may have
    // been rendered leaning left, so its first save with a placement renders it once.
    // Stamping the logo's position and size on such a clip renders it once too, but only when a logo is shown: the
    // render it had may have drawn it with the old sizing.
    const logoShown = Boolean(church?.logoKey && church.logoOn);
    const onScreen = same("captionStyle") && same("showTitle") && same("captionPlacement") && (!logoShown || (same("logoPosition") && same("logoSize"))) && (same("highlightColor") || (c.highlightColor == null && next.highlightColor === HIGHLIGHT_MAIN)) && same("scriptureDisplay") && (next.scriptureDisplay === "off" || (same("scriptureReference") && same("scriptureText")));
    if (onScreen) {
      if ((Object.keys(next) as (keyof typeof next)[]).every(same)) return json(toClipSummary(c));
      const [row] = await tx.update(clips).set(next).where(eq(clips.id, c.id)).returning();
      return json(toClipSummary(row!));
    }
    // A new look isn't a hand edit: Redo clips may still replace this clip (only words, trims and titles count).
    const [row] = await tx
      .update(clips)
      .set({ ...next, captionRevision: c.captionRevision + 1, status: "pending", lastError: null })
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
    sermonSpeaker: s.speakerOverride,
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
        // Older finished previews of this clip (before a trim) are no longer needed. A `.part.mp4` is another
        // version still being made, so it is left alone.
        const dir = dirname(deps.storage.pathFor(key));
        for (const f of await readdir(dir)) {
          if (f.startsWith(`${c.id}-`) && f.endsWith(".mp4") && !f.includes(".part.") && !key.endsWith(`/${f}`)) await deps.storage.remove(`${dirname(key)}/${f}`);
        }
      })().finally(() => making.delete(key));
      making.set(key, job);
    }
    await job;
  }
  return serveFile(deps.storage.file(key), req, { "cache-control": "private, max-age=86400" });
}

// ── Branding ──

/** `GET /api/churches/:id/branding`. */
export async function getBranding(db: Db, churchId: string): Promise<Response> {
  const b = await toChurchBranding(db, churchId);
  return b ? json(b) : error(404, "church not found");
}

/**
 * `PUT /api/churches/:id/branding`: colours, font, logo, speaker name, caption placement, highlight, logo position and size. New
 * and re-rendered clips use them from now on, except placement and the logo's position and size: like the caption
 * style, Make clips copies them onto each new clip, so clips already made keep theirs (a clip made before they existed
 * has none and follows the church's until its look is saved). Saving Branding re-renders no clip.
 * A logo uploaded since the page loaded is staged until here (spec criterion 5: nothing changes before Save).
 */
export async function saveBranding(deps: CaptionStyleDeps, churchId: string, req: Request): Promise<Response> {
  const { db, storage } = deps;
  const input = await readJson(req, SaveBrandingInput);
  if (!input.ok) return input.response;
  if (!(await churchWithSettings(db, churchId))) return error(404, "church not found");
  await ensureSettings(db, churchId);
  const d = input.data;
  const [old] = await db.select({ key: churchSettings.brandLogoKey }).from(churchSettings).where(eq(churchSettings.churchId, churchId));
  let logoKey = old?.key ?? null;
  // The staged upload this Save commits, moved to its final name before the row names it.
  let committed: { pending: string; key: string } | null = null;
  if (d.logo === "remove") logoKey = null;
  else if (d.logo !== "keep") {
    const pending = pendingLogoKey(churchId, d.logo.upload);
    if (!(await storage.exists(pending))) return error(422, "That logo upload has expired. Upload it again, then save.");
    logoKey = `${brandDir(churchId)}/logo-${crypto.randomUUID()}.png`;
    await storage.move(pending, logoKey);
    committed = { pending, key: logoKey };
  }
  try {
    await db
      .update(churchSettings)
      .set({
        brandColors: d.colors,
        brandFont: d.font,
        speakerName: d.speakerName,
        brandLogoKey: logoKey,
        brandLogoOn: d.logoOn && logoKey != null,
        ...(d.captionPlacement ? { captionPlacement: d.captionPlacement } : {}),
        ...(d.logoPosition ? { logoPosition: d.logoPosition } : {}),
        ...(d.logoSize ? { logoSize: d.logoSize } : {}),
        ...(d.highlightColor ? { highlightColor: d.highlightColor } : {}),
      })
      .where(eq(churchSettings.churchId, churchId));
  } catch (err) {
    // Nothing names the new file: put the upload back where it was staged, so no logo is left behind and a retry of
    // the same Save still finds it.
    const c = committed;
    if (c) await storage.move(c.key, c.pending).catch(() => storage.remove(c.key));
    throw err;
  }
  if (old?.key && old.key !== logoKey) await storage.remove(old.key);
  // Only stale uploads go: a logo staged in another Branding tab, not yet saved, stays until its own Save or a day.
  await sweepPendingLogos(storage, churchId);
  return getBranding(db, churchId);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const brandDir = (churchId: string) => `${churchDir(churchId)}/brand`;
const pendingLogoKey = (churchId: string, upload: string) => `${brandDir(churchId)}/pending-${upload}.png`;
/** How long an unsaved logo upload is kept: the pastor may take a while to decide, but a closed tab leaves it behind. */
export const PENDING_LOGO_TTL_MS = 24 * 60 * 60 * 1000;

/** Remove unsaved logo uploads older than `olderThanMs` (by default a tab closed before Save, a day ago). */
async function sweepPendingLogos(storage: MediaStorage, churchId: string, olderThanMs = PENDING_LOGO_TTL_MS): Promise<void> {
  const now = Date.now();
  const dir = brandDir(churchId);
  const names = await readdir(storage.pathFor(dir)).catch(() => [] as string[]);
  for (const f of names) {
    if (!/^pending-[0-9a-f-]{36}\.png$/.test(f)) continue;
    const at = await stat(storage.pathFor(`${dir}/${f}`)).then((st) => st.mtimeMs).catch(() => now);
    if (now - at >= olderThanMs) await storage.remove(`${dir}/${f}`);
  }
}

/**
 * A PNG's width and height from its header (the signature, then IHDR as the first chunk), or null if the bytes don't
 * start like a PNG. Read before ffmpeg decodes anything, so the pixel cap holds whatever the file claims to compress.
 */
export function pngSize(bytes: Uint8Array): { width: number; height: number } | null {
  const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.byteLength < 24 || SIGNATURE.some((b, i) => bytes[i] !== b)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (String.fromCharCode(...bytes.subarray(12, 16)) !== "IHDR") return null;
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  return width > 0 && height > 0 ? { width, height } : null;
}

const MB = `${Math.round(BRANDING_RULES.logoMaxBytes / 1024 / 1024)} MB`;

/**
 * `PUT /api/churches/:id/branding/logo`: a PNG logo (body), scaled to fit `BRANDING_RULES.logoMaxPx` with its
 * transparency and staged in local media storage. Clips don't use it until Branding's Save names it; the render reads
 * it from disk, never over http.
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
  const size = pngSize(bytes);
  if (!size) return error(422, "That file isn't a PNG image Studio can read.");
  const side = BRANDING_RULES.logoMaxSourceSide;
  if (size.width > side || size.height > side || size.width * size.height > BRANDING_RULES.logoMaxSourcePixels) {
    return error(413, `The logo is ${size.width} × ${size.height} pixels. Use one at most ${side} pixels on each side.`);
  }
  const dir = brandDir(churchId);
  const upload = `${dir}/upload-${crypto.randomUUID()}.png`;
  const staged = crypto.randomUUID();
  const key = pendingLogoKey(churchId, staged);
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
  // The same page's earlier upload, replaced before Save, is no longer needed. Another tab's upload isn't named here.
  const replaces = new URL(req.url).searchParams.get("replaces");
  if (replaces && UUID.test(replaces) && replaces !== staged) await deps.storage.remove(pendingLogoKey(churchId, replaces));
  await sweepPendingLogos(deps.storage, churchId);
  const body: LogoUpload = { upload: staged, logoUrl: mediaPath(key) };
  return json(body);
}
