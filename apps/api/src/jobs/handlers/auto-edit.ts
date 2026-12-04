import { bumpers, type Sermon, sermons } from "@studio/db";
import { EDIT_RULES, type EditReport } from "@studio/shared";
import { and, eq, inArray } from "drizzle-orm";
import { type AudioAnalysis, analyzeLevels, readWavLevels } from "../../edit/analysis.ts";
import { type Boundaries, detectSermon, refineWithTranscript } from "../../edit/boundaries.ts";
import { planEdit } from "../../edit/plan.ts";
import { localTranscriber, type TranscriptSegment } from "../../edit/transcriber.ts";
import {
  extractAudioArgs,
  measureLoudnessArgs,
  parseLoudness,
  probe,
  type RenderInput,
  renderEditArgs,
  renderTarget,
  run,
} from "../../media/ffmpeg.ts";
import { sermonKey } from "../../media/storage.ts";
import type { JobContext, JobKindHandler } from "../types.ts";

/** What an edit job is asked to do. `reanalyze: false` is a re-render after a nudge. */
export interface AutoEditPayload {
  revision: number;
  reanalyze: boolean;
}

const fmt = (s: number) => {
  const t = Math.max(0, Math.round(s));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const sec = String(t % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
};

/**
 * Raw service → edited master. Steps: extract audio, analyze it, find the sermon, plan the pause cuts,
 * measure loudness, render with the opening/closing clips.
 *
 * Safe to run twice: every output has a fixed key per revision and is overwritten, and the result is
 * committed only while the job's revision is still the sermon's current one. A job overtaken by a newer
 * edit (a nudge while it ran) discards its output instead of overwriting the newer result.
 */
async function runAutoEdit(job: { id: string; sermonId: string; payload: Record<string, unknown> }, ctx: JobContext) {
  const { db, storage, step, log } = ctx;
  const payload = job.payload as unknown as AutoEditPayload;
  const [sermon] = await db.select().from(sermons).where(eq(sermons.id, job.sermonId));
  if (!sermon) throw new Error(`sermon ${job.sermonId} not found`);
  if (!sermon.rawStorageKey) throw new Error("sermon has no raw upload");
  if (sermon.editRevision !== payload.revision) return { superseded: true, revision: payload.revision };

  const key = (name: string) => sermonKey(sermon.churchId, sermon.id, name);
  const rawPath = storage.pathFor(sermon.rawStorageKey);
  const wavKey = key("work/audio16k.wav");
  const analysisKey = key("work/analysis.json");

  // 1–3: analysis and boundaries (skipped on a re-render that has an analysis to reuse).
  let analysis: AudioAnalysis;
  let boundaries: Boundaries;
  let detected: { startSeconds: number; endSeconds: number };
  let transcriberName: string | null = null;
  const reuse = !payload.reanalyze && sermon.analysisStorageKey && sermon.sermonStartSeconds != null && sermon.sermonEndSeconds != null;
  if (reuse) {
    for (const k of ["extract_audio", "analyze_audio", "detect_sermon"] as const) await step(k, "skipped", "Reused from the first edit");
    analysis = (await storage.file(sermon.analysisStorageKey!).json()) as AudioAnalysis;
    boundaries = { startSeconds: sermon.sermonStartSeconds!, endSeconds: sermon.sermonEndSeconds!, method: "manual" };
    detected = { startSeconds: sermon.detectedStartSeconds ?? boundaries.startSeconds, endSeconds: sermon.detectedEndSeconds ?? boundaries.endSeconds };
  } else {
    await step("extract_audio", "running");
    await run("ffmpeg", extractAudioArgs(rawPath, await storage.prepareWrite(wavKey)));
    await step("extract_audio", "done", "16 kHz mono");

    await step("analyze_audio", "running");
    analysis = analyzeLevels(await readWavLevels(storage.pathFor(wavKey)));
    await storage.write(analysisKey, JSON.stringify(analysis));
    const secs = (kind: string) => analysis.timeline.filter((r) => r.kind === kind).reduce((n, r) => n + r.endSeconds - r.startSeconds, 0);
    await step("analyze_audio", "done", `${fmt(secs("speech"))} speech, ${fmt(secs("music"))} music, ${analysis.silences.length} silences`);

    await step("detect_sermon", "running");
    boundaries = detectSermon(analysis);
    const transcriber = await localTranscriber();
    if (transcriber && boundaries.method === "audio") {
      transcriberName = transcriber.name;
      await step("detect_sermon", "running", `Listening with ${transcriber.name}`);
      const workDir = (await storage.prepareWrite(key("work/x"))).replace(/\/x$/, "");
      const ranges = [
        { startSeconds: Math.max(0, boundaries.startSeconds - 30), endSeconds: Math.min(boundaries.endSeconds, boundaries.startSeconds + 600) },
        { startSeconds: Math.max(boundaries.startSeconds, boundaries.endSeconds - 300), endSeconds: Math.min(analysis.durationSeconds, boundaries.endSeconds + 30) },
      ];
      const segments: TranscriptSegment[] = [];
      for (const r of ranges) segments.push(...(await transcriber.transcribe(storage.pathFor(wavKey), r, workDir)));
      boundaries = refineWithTranscript(boundaries, segments);
    }
    detected = { startSeconds: boundaries.startSeconds, endSeconds: boundaries.endSeconds };
    await step(
      "detect_sermon",
      "done",
      boundaries.method === "whole-recording"
        ? "No clear sermon found; using the whole recording"
        : `Sermon from ${fmt(boundaries.startSeconds)} to ${fmt(boundaries.endSeconds)}`,
    );
  }

  // 4: pauses.
  await step("trim_pauses", "running");
  const plan = planEdit(analysis.silences, boundaries.startSeconds, boundaries.endSeconds);
  await step("trim_pauses", "done", `${plan.pausesShortened} pauses shortened, ${plan.removedSeconds.toFixed(1)} s removed`);

  // 5: loudness, measured on the trimmed sermon audio.
  await step("measure_loudness", "running");
  const loudness = parseLoudness((await run("ffmpeg", measureLoudnessArgs(rawPath, plan))).stderr);
  await step("measure_loudness", "done", `${Number(loudness.input_i).toFixed(1)} LUFS → ${EDIT_RULES.loudnessLufs} LUFS`);

  // 6: render.
  await step("render", "running", "0%");
  const clips = await loadClips(ctx, sermon);
  const rawProbe = await probe(rawPath);
  const sermonSeconds = plan.keeps.reduce((n, k) => n + k.endSeconds - k.startSeconds, 0);
  const expected = sermonSeconds + (clips.opening?.durationSeconds ?? 0) + (clips.closing?.durationSeconds ?? 0);
  const masterKey = key(`master-r${payload.revision}.mp4`);
  await run(
    "ffmpeg",
    renderEditArgs({
      raw: rawPath,
      plan,
      opening: clips.opening,
      closing: clips.closing,
      target: renderTarget(rawProbe.video),
      loudness,
      output: await storage.prepareWrite(masterKey),
    }),
    { onProgress: (t) => void step("render", "running", `${Math.min(99, Math.floor((t / expected) * 100))}%`).catch(() => {}) },
  );
  const master = await probe(storage.pathFor(masterKey));
  if (!master.video || !master.hasAudio) throw new Error("the rendered sermon is missing its video or audio track");
  if (Math.abs(master.durationSeconds - expected) > 2) {
    throw new Error(`rendered ${master.durationSeconds.toFixed(1)} s, expected about ${expected.toFixed(1)} s`);
  }
  await step("render", "done", `${fmt(master.durationSeconds)} long`);

  // A re-render that kept the detected times is still "detected"; one that moved them is "manual".
  const moved = plan.startSeconds !== detected.startSeconds || plan.endSeconds !== detected.endSeconds;
  const report: EditReport = {
    revision: payload.revision,
    rawDurationSeconds: analysis.durationSeconds,
    sermonStartSeconds: plan.startSeconds,
    sermonEndSeconds: plan.endSeconds,
    boundaryMethod: reuse && !moved ? (sermon.boundaryMethod ?? "manual") : boundaries.method,
    transcriber: transcriberName,
    pausesShortened: plan.pausesShortened,
    pauseSecondsRemoved: plan.removedSeconds,
    inputLoudnessLufs: Number(loudness.input_i),
    targetLoudnessLufs: EDIT_RULES.loudnessLufs,
    openingClipSeconds: clips.opening?.durationSeconds ?? null,
    closingClipSeconds: clips.closing?.durationSeconds ?? null,
    outputDurationSeconds: master.durationSeconds,
  };
  const committed = await db
    .update(sermons)
    .set({
      status: "ready",
      masterStorageKey: masterKey,
      durationSeconds: master.durationSeconds,
      sermonStartSeconds: plan.startSeconds,
      sermonEndSeconds: plan.endSeconds,
      detectedStartSeconds: detected.startSeconds,
      detectedEndSeconds: detected.endSeconds,
      boundaryMethod: reuse && !moved ? (sermon.boundaryMethod ?? "manual") : boundaries.method,
      analysisStorageKey: analysisKey,
      timeline: analysis.timeline,
      editReport: report,
    })
    .where(and(eq(sermons.id, sermon.id), eq(sermons.editRevision, payload.revision)))
    .returning({ id: sermons.id });
  if (committed.length === 0) {
    log("superseded by a newer edit; discarding output", { revision: payload.revision });
    await storage.remove(masterKey);
    return { superseded: true, revision: payload.revision };
  }
  if (sermon.masterStorageKey && sermon.masterStorageKey !== masterKey) await storage.remove(sermon.masterStorageKey);
  return { ...report, masterKey };
}

async function loadClips({ db, storage }: JobContext, sermon: Sermon): Promise<{ opening: RenderInput | null; closing: RenderInput | null }> {
  const ids = [sermon.openingBumperId, sermon.closingBumperId].filter((id): id is string => Boolean(id));
  const rows = ids.length ? await db.select().from(bumpers).where(inArray(bumpers.id, ids)) : [];
  const toInput = (id: string | null): RenderInput | null => {
    const b = id ? rows.find((r) => r.id === id) : undefined;
    if (!b) return null;
    return { path: storage.pathFor(b.storageKey), durationSeconds: b.durationSeconds ?? 0, hasAudio: b.hasAudio };
  };
  return { opening: toInput(sermon.openingBumperId), closing: toInput(sermon.closingBumperId) };
}

export const autoEdit: JobKindHandler = {
  run: (job, ctx) => runAutoEdit(job, ctx),
  async onFailed(job, { db }) {
    const payload = job.payload as unknown as AutoEditPayload;
    // Only the current revision's failure changes the sermon; the last good master stays playable.
    await db
      .update(sermons)
      .set({ status: "failed" })
      .where(and(eq(sermons.id, job.sermonId), eq(sermons.editRevision, payload.revision)));
  },
};
