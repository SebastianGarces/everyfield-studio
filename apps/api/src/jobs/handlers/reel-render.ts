import { clips, sermons } from "@studio/db";
import { CLIP_RULES, REEL_ASPECT } from "@studio/shared";
import { and, eq } from "drizzle-orm";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { blankStripPng, CAPTION_STRIP, captionConcatList, captionFont, captionStates, renderCaptionPng } from "../../clips/captions.ts";
import { cropWidth, type Framing, findFraming } from "../../clips/framing.ts";
import { captionRenderer, parseRate, plainCaptionError, renderCaptionLayer } from "../../clips/remotion-captions.ts";
import { lookInputs, overlayTitle } from "../../clips/caption-look.ts";
import { dbUsageSink, metered } from "../../ai/metered.ts";
import { captionLook, drawsAnything, titleShown } from "@studio/captions";
import { probe, reelArgs, run } from "../../media/ffmpeg.ts";
import { sermonKey } from "../../media/storage.ts";
import { NonRetryableError } from "../errors.ts";
import type { JobKindHandler } from "../types.ts";

export interface ReelRenderPayload {
  captionRevision: number;
}

/**
 * Render one 9:16 clip with burned-in captions (spec criteria 7 and 8). The crop is found once per clip and
 * kept, so re-rendering after a caption fix frames it the same way.
 *
 * Safe to run twice: the output key is fixed per caption revision. The result is committed only while the
 * clip still exists at this caption revision; a clip removed or re-captioned mid-render discards its output.
 */
export const reelRender: JobKindHandler = {
  async run(job, { db, storage, step, signal, ai, log }) {
    const payload = job.payload as unknown as ReelRenderPayload;
    if (!job.clipId) throw new NonRetryableError("reel_render job has no clipId");
    const [clip] = await db.select().from(clips).where(eq(clips.id, job.clipId));
    if (!clip) return { removed: true };
    if (clip.captionRevision !== payload.captionRevision) return { superseded: true };
    const [sermon] = await db.select().from(sermons).where(eq(sermons.id, clip.sermonId));
    if (!sermon?.masterStorageKey || sermon.editRevision !== clip.editRevision) {
      throw new NonRetryableError("This clip was cut from an earlier edit of the sermon, which is gone. Make clips again.");
    }
    await step("render", "running");
    await db.update(clips).set({ status: "rendering", lastError: null }).where(eq(clips.id, clip.id));

    const master = storage.pathFor(sermon.masterStorageKey);
    const source = (await probe(master)).video;
    if (!source) throw new NonRetryableError("the edited sermon has no video track");
    const duration = clip.endSeconds - clip.startSeconds;
    // Found once and kept, so a caption fix re-renders with the same framing.
    let framing: Framing | null =
      clip.framing === "fit" ? { framing: "fit" } : clip.framing === "crop" && clip.cropX != null ? { framing: "crop", x: clip.cropX } : null;
    if (!framing) {
      framing = await findFraming(master, source, clip.startSeconds, duration, signal);
      await db
        .update(clips)
        .set({ framing: framing.framing, cropX: framing.framing === "crop" ? framing.x : null })
        .where(eq(clips.id, clip.id));
    }

    const base = `reels/${clip.id}-c${payload.captionRevision}`;
    const outKey = sermonKey(sermon.churchId, sermon.id, `${base}.mp4`);
    const workDir = await storage.prepareWrite(sermonKey(sermon.churchId, sermon.id, `work/${base}/x`)).then((p) => p.replace(/\/x$/, ""));
    try {
      const lines = clip.captions.filter((l) => l.text.trim());
      let captions: { list: string; top: number } | { layerInput: string[] } | null = null;
      const renderer = (() => {
        try {
          return captionRenderer();
        } catch (err) {
          throw new NonRetryableError((err as Error).message);
        }
      })();
      if (renderer === "remotion") {
        // Remotion draws the clip's look (style, title, logo, scripture) as a transparent layer; the same ffmpeg pass
        // overlays it (SPEED.md). The church's branding is read now, so a re-render picks up a branding change.
        const { style, props } = captionLook(await lookInputs(db, storage, clip, sermon, { logo: "data", shortTitle: null }));
        // A long title on screen gets a shorter overlay title, drawn only if the title can't fit on 2 lines. The AI gets
        // SHORT_TITLE_TIMEOUT_MS at most; past that the render goes on without it.
        if (titleShown(style, props)) {
          const backend = await ai().catch(() => null);
          const model = backend ? metered(backend, dbUsageSink(db), { sermonId: sermon.id }) : null;
          const short = await overlayTitle(db, clip, model, { signal, log });
          if (short.note) log("overlay title", { note: short.note });
          props.shortTitle = short.shortTitle ?? undefined;
        }
        // Nothing to draw (no captions, title, scripture or logo): no layer, the cut is overlaid with nothing.
        if (drawsAnything(style, props)) {
          await step("render", "running", "captions");
          try {
            captions = await renderCaptionLayer({ style, props, fps: parseRate(source.fps), durationSeconds: duration, workDir, signal });
          } catch (err) {
            if (signal?.aborted) throw err;
            // The clip shows one plain line; Remotion's full error (often many lines) stays here in the log.
            log("caption layer failed", { error: err instanceof Error ? (err.stack ?? err.message) : String(err) });
            throw new Error(plainCaptionError(err));
          }
        }
      } else if (lines.length) {
        // The resvg kill switch: plain captions centred on the frame, no styles. It ignores the clip's look, placement
        // included ("Leave room for app buttons" applies to the Remotion styles only).
        const font = await captionFont().catch((err: Error) => {
          throw new NonRetryableError(err.message);
        });
        // Each line grows a word at a time, each word on screen from when it is spoken. This look reads in capitals.
        const states = captionStates(lines.map((l) => ({ ...l, text: l.text.toUpperCase() })));
        const files = await Promise.all(
          states.map(async (st, i) => {
            const path = join(workDir, `cap-${String(i).padStart(4, "0")}.png`);
            await Bun.write(path, renderCaptionPng(st.text, font, st.shown));
            return path;
          }),
        );
        const blank = join(workDir, "blank.png");
        await Bun.write(blank, blankStripPng());
        const list = join(workDir, "captions.ffconcat");
        await Bun.write(list, captionConcatList(states, files, blank, duration));
        captions = { list, top: CAPTION_STRIP.top };
      }
      await run(
        "ffmpeg",
        reelArgs({
          input: master,
          output: await storage.prepareWrite(outKey),
          startSeconds: clip.startSeconds,
          endSeconds: clip.endSeconds,
          frame: framing.framing === "crop" ? { ...framing, width: cropWidth(source.width, source.height), height: source.height } : framing,
          captions,
        }),
        { signal, onProgress: (t) => void step("render", "running", `${Math.min(99, Math.floor((t / duration) * 100))}%`).catch(() => {}) },
      );
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }

    const out = await probe(storage.pathFor(outKey));
    if (out.video?.width !== REEL_ASPECT.width || out.video?.height !== REEL_ASPECT.height) {
      throw new Error(`clip rendered at ${out.video?.width}x${out.video?.height}, expected 1080x1920`);
    }
    if (!out.hasAudio) throw new Error("the rendered clip has no sound");
    if (Math.abs(out.durationSeconds - duration) > 0.5 || out.durationSeconds < CLIP_RULES.minSeconds - 0.5) {
      throw new Error(`clip rendered ${out.durationSeconds.toFixed(1)} s, expected ${duration.toFixed(1)} s`);
    }

    const committed = await db
      .update(clips)
      .set({ status: "ready", storageKey: outKey, lastError: null })
      .where(and(eq(clips.id, clip.id), eq(clips.captionRevision, payload.captionRevision)))
      .returning({ id: clips.id });
    if (committed.length === 0) {
      await storage.remove(outKey);
      return { superseded: true };
    }
    if (clip.storageKey && clip.storageKey !== outKey) await storage.remove(clip.storageKey);
    await step("render", "done", `${out.durationSeconds.toFixed(1)} s, 1080x1920`);
    return { key: outKey, durationSeconds: out.durationSeconds, ...framing, captions: clip.captions.length, renderer: captionRenderer() };
  },
  async onFailed(job, { db }, message) {
    if (!job.clipId) return;
    const payload = job.payload as unknown as ReelRenderPayload;
    await db
      .update(clips)
      .set({ status: "failed", lastError: message })
      .where(and(eq(clips.id, job.clipId), eq(clips.captionRevision, payload.captionRevision)));
  },
};
