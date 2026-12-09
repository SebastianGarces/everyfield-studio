import { DEFAULT_CAPTION_STYLE, type LookInputs, titleShown } from "@studio/captions";
import { churches, churchSettings, type Clip, clips, type Db, type DbTx, type Sermon, sermons } from "@studio/db";
import type { ChurchBranding, ClipLook } from "@studio/shared";
import { and, desc, eq } from "drizzle-orm";
import { OVERLAY_TITLE_NEEDED_OVER, writeShortTitle } from "../ai/copy.ts";
import type { AiModel } from "../ai/model.ts";
import { wordsKey } from "../jobs/handlers/make-clips.ts";
import type { MediaStorage } from "../media/storage.ts";
import { mediaPath } from "../routes/sermons.ts";
import { recaseLegacyLines } from "./remotion-captions.ts";

/**
 * A clip's caption look as Studio stores it: the clip's choices (style, top title, scripture, overlay title), the
 * church's style and branding (read live, so a branding change reaches every clip rendered after it), and the
 * sermon's speaker. `captionLook` (in @studio/captions) turns these into the props both the render and the browser
 * preview draw.
 */

type Settings = typeof churchSettings.$inferSelect;

export async function churchWithSettings(db: Db | DbTx, churchId: string): Promise<{ name: string; settings: Settings | null } | null> {
  const [row] = await db
    .select({ name: churches.name, settings: churchSettings })
    .from(churches)
    .leftJoin(churchSettings, eq(churchSettings.churchId, churches.id))
    .where(eq(churches.id, churchId));
  return row ?? null;
}

/** The church's settings row, made with its defaults if the church has none yet. */
export async function ensureSettings(db: Db | DbTx, churchId: string): Promise<void> {
  await db.insert(churchSettings).values({ churchId }).onConflictDoNothing();
}

/** The church's latest finished clip of a sermon's current edit: what Settings > Branding previews on. */
export async function previewClipId(db: Db | DbTx, churchId: string): Promise<string | null> {
  const [row] = await db
    .select({ id: clips.id })
    .from(clips)
    .innerJoin(sermons, eq(sermons.id, clips.sermonId))
    .where(and(eq(sermons.churchId, churchId), eq(clips.status, "ready"), eq(clips.editRevision, sermons.editRevision)))
    .orderBy(desc(clips.updatedAt))
    .limit(1);
  return row?.id ?? null;
}

export async function toChurchBranding(db: Db | DbTx, churchId: string): Promise<ChurchBranding | null> {
  const c = await churchWithSettings(db, churchId);
  if (!c) return null;
  const s = c.settings;
  return {
    churchId,
    churchName: c.name,
    colors: s?.brandColors ?? [],
    font: s?.brandFont ?? null,
    logoUrl: s?.brandLogoKey ? mediaPath(s.brandLogoKey) : null,
    logoOn: Boolean(s?.brandLogoKey && s.brandLogoOn),
    speakerName: s?.speakerName ?? null,
    captionStyle: s?.captionStyle ?? null,
    captionShowTitle: s?.captionShowTitle ?? null,
    captionPlacement: s?.captionPlacement ?? null,
    logoPosition: s?.logoPosition ?? null,
    logoSize: s?.logoSize ?? null,
    highlightColor: s?.highlightColor ?? null,
    previewClipId: await previewClipId(db, churchId),
  };
}

export function toClipLook(c: Clip): ClipLook {
  return {
    style: c.captionStyle,
    showTitle: c.showTitle,
    placement: c.captionPlacement,
    logo: { position: c.logoPosition, size: c.logoSize },
    highlight: c.highlightColor,
    scripture: { display: c.scriptureDisplay, reference: c.scriptureReference, text: c.scriptureText },
    // A short title written for an earlier title doesn't shorten this one.
    shortTitle: c.shortTitle && c.shortTitleFor === c.title ? c.shortTitle : null,
  };
}

/**
 * The caption lines as the styles draw them: as stored. A clip still in capitals (`captionsCased` false: made before
 * captions kept their case, and not yet recased by `caseLegacyCaptions`) is recased the same strict way for the render
 * when its transcript is cached, else drawn as stored.
 */
export async function styledLines(storage: MediaStorage, clip: Clip, sermon: Pick<Sermon, "id" | "churchId">) {
  const lines = clip.captions.filter((l) => l.text.trim());
  if (clip.captionsCased) return lines;
  const transcript = await cachedWords(storage, sermon, clip.editRevision);
  return transcript ? recaseLegacyLines(lines, transcript, clip.startSeconds).lines : lines;
}

async function cachedWords(storage: MediaStorage, sermon: Pick<Sermon, "id" | "churchId">, editRevision: number) {
  const wk = wordsKey(sermon.churchId, sermon.id, editRevision);
  if (!(await storage.exists(wk))) return null;
  return ((await storage.file(wk).json()) as { words: { text: string; startSeconds: number }[] }).words;
}

/**
 * At API start: clips made before captions kept their case have them in capitals. Recase each from its transcript
 * (`recaseLegacyLines`: only words that are exactly the capitals of the transcript word at that time; a word a person
 * retyped stays as stored) and mark it cased, so the editor shows and compares the real case. No re-render.
 *
 * The captions as they were go to `captionsBeforeRecase`, so `REVERT_RECASE_SQL` restores them exactly; any later
 * edit or trim clears that copy. Idempotent: only clips still uncased are read, and a clip is written only while
 * still uncased at the caption revision it was read at (so a concurrent edit wins). A clip whose transcript is gone
 * stays as it is and is tried again next start.
 */
export async function caseLegacyCaptions(
  db: Db,
  storage: MediaStorage,
  log: (message: string) => void = console.error,
): Promise<{ clips: number; words: number; skipped: number }> {
  const done = { clips: 0, words: 0, skipped: 0 };
  // A data fix-up never keeps the app down: any failure is logged and that clip stays uncased (drawn as stored).
  let rows: { clip: Clip; sermon: { id: string; churchId: string } }[];
  try {
    rows = await db
      .select({ clip: clips, sermon: { id: sermons.id, churchId: sermons.churchId } })
      .from(clips)
      .innerJoin(sermons, eq(sermons.id, clips.sermonId))
      .where(eq(clips.captionsCased, false));
  } catch (err) {
    log(`captions: recase skipped: ${err instanceof Error ? err.message : String(err)}`);
    return done;
  }
  // One read of a sermon's transcript per edit, however many of its clips need it.
  const transcripts = new Map<string, Promise<Awaited<ReturnType<typeof cachedWords>>>>();
  for (const { clip, sermon } of rows) {
    try {
      const key = wordsKey(sermon.churchId, sermon.id, clip.editRevision);
      if (!transcripts.has(key)) transcripts.set(key, cachedWords(storage, sermon, clip.editRevision));
      const transcript = await transcripts.get(key)!;
      if (!transcript) continue;
      const { lines, words } = recaseLegacyLines(clip.captions, transcript, clip.startSeconds);
      const updated = await db
        .update(clips)
        .set({ captions: lines, captionsCased: true, captionsBeforeRecase: clip.captions })
        .where(and(eq(clips.id, clip.id), eq(clips.captionsCased, false), eq(clips.captionRevision, clip.captionRevision)))
        .returning({ id: clips.id });
      if (updated.length) {
        done.clips++;
        done.words += words;
      }
    } catch (err) {
      done.skipped++;
      log(`captions: recase skipped clip ${clip.id}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return done;
}

/**
 * Undo `caseLegacyCaptions`: every recased clip nobody has edited or trimmed since gets its captions back exactly as
 * stored before (capitals) and is marked uncased again. One statement; ROOT-CAUSE.md in the design repo shows the
 * command.
 */
export const REVERT_RECASE_SQL =
  "UPDATE clips SET captions = captions_before_recase, captions_cased = false, captions_before_recase = NULL WHERE captions_before_recase IS NOT NULL";

/** The one start-up log line. */
export const recaseLogLine = (r: { clips: number; words: number; skipped: number }) =>
  `captions: recased ${r.words} words in ${r.clips} older clips (retyped words left as stored)${r.skipped ? `; ${r.skipped} skipped, see above` : ""}`;

/**
 * Everything that decides the clip's caption layer. The logo goes to the render as a `data:` URL read from local
 * media storage (nothing is fetched over http at render time); the preview gets its media URL instead.
 */
export async function lookInputs(
  db: Db,
  storage: MediaStorage,
  clip: Clip,
  sermon: Sermon,
  o: { logo: "data" | "url"; shortTitle: string | null },
): Promise<LookInputs> {
  const c = await churchWithSettings(db, sermon.churchId);
  const s = c?.settings ?? null;
  const look = toClipLook(clip);
  let logo: string | null = null;
  if (s?.brandLogoKey && s.brandLogoOn && (await storage.exists(s.brandLogoKey))) {
    logo =
      o.logo === "url" ? mediaPath(s.brandLogoKey) : `data:image/png;base64,${Buffer.from(await storage.file(s.brandLogoKey).arrayBuffer()).toString("base64")}`;
  }
  return {
    clipStyle: look.style,
    clipShowTitle: look.showTitle,
    churchStyle: s?.captionStyle ?? null,
    churchShowTitle: s?.captionShowTitle ?? null,
    clipPlacement: look.placement,
    churchPlacement: s?.captionPlacement ?? null,
    clipLogo: look.logo,
    churchLogo: { position: s?.logoPosition ?? null, size: s?.logoSize ?? null },
    clipHighlight: look.highlight,
    churchHighlight: s?.highlightColor ?? null,
    scripture: look.scripture,
    lines: await styledLines(storage, clip, sermon),
    title: clip.title,
    shortTitle: o.shortTitle,
    durationSeconds: clip.endSeconds - clip.startSeconds,
    sermonSpeaker: sermon.speakerOverride,
    churchSpeaker: s?.speakerName ?? null,
    brand: { name: c?.name ?? "", colors: s?.brandColors ?? [], font: s?.brandFont ?? null, logo, logoOn: logo != null },
  };
}

/** The most a render waits for the AI's short title (owner call after the PR #54 review: 20–30 s). */
export const SHORT_TITLE_TIMEOUT_MS = 25_000;

/**
 * The overlay title for the clip's current title: the one Make clips wrote, while the title is unchanged; else, for a
 * title long enough that it may not fit on 2 lines, a new one from the AI, kept on the clip for the next render. Null
 * when the title is short, the AI is off, or it gave none: the title policy then shrinks the title (never "…").
 */
export async function overlayTitle(
  db: Db,
  clip: Clip,
  model: AiModel | null,
  o: { signal?: AbortSignal; log?: (message: string, fields?: Record<string, unknown>) => void; timeoutMs?: number } = {},
): Promise<{ shortTitle: string | null; note: string | null }> {
  const stored = toClipLook(clip).shortTitle;
  if (stored) return { shortTitle: stored, note: null };
  if (clip.title.trim().length <= OVERLAY_TITLE_NEEDED_OVER || !model) return { shortTitle: null, note: null };
  // This call sits in the render, so it gets its own short deadline (both tries together); the model is stopped then.
  const timeoutMs = o.timeoutMs ?? SHORT_TITLE_TIMEOUT_MS;
  const stop = new AbortController();
  const signal = o.signal ? AbortSignal.any([o.signal, stop.signal]) : stop.signal;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      stop.abort();
      resolve(null);
    }, timeoutMs);
  });
  const asked = writeShortTitle(clip.title, model, {
    signal,
    // The deadline's own abort is reported once, by the note below; only other failures are logged here.
    onError: (err) => {
      if (!stop.signal.aborted) o.log?.("short title failed", { error: err instanceof Error ? err.message : String(err) });
    },
  }).catch((err: unknown) => {
    if (o.signal?.aborted || !stop.signal.aborted) throw err;
    return null; // stopped by the deadline
  });
  const got = await Promise.race([asked, timedOut]).finally(() => clearTimeout(timer));
  o.signal?.throwIfAborted();
  if (!got) return { shortTitle: null, note: `short title skipped: the AI took over ${Math.round(timeoutMs / 1000)} s` };
  if (!got.copy) return { shortTitle: null, note: got.note };
  // Kept only for the title it shortens; a title edited meanwhile leaves the clip as it is.
  await db.update(clips).set({ shortTitle: got.copy, shortTitleFor: clip.title }).where(and(eq(clips.id, clip.id), eq(clips.title, clip.title)));
  return { shortTitle: got.copy, note: got.note };
}

/** Whether the clip, as it would render now (its style, else the church's), shows its title on screen. */
export async function clipShowsTitle(db: Db | DbTx, clip: Pick<Clip, "title" | "captionStyle" | "showTitle">, churchId: string): Promise<boolean> {
  const c = await churchWithSettings(db, churchId);
  const style = clip.captionStyle ?? c?.settings?.captionStyle ?? DEFAULT_CAPTION_STYLE;
  const showTitle = clip.captionStyle ? clip.showTitle : (c?.settings?.captionShowTitle ?? null);
  return titleShown(style, { title: clip.title, showTitle: showTitle ?? undefined });
}
