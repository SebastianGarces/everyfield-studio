import { bumpers, type ProcessingJob, type Sermon, sermons } from "@studio/db";
import { type Closing, EDIT_RULES, type EditReport, type StartPick } from "@studio/shared";
import { and, eq, inArray } from "drizzle-orm";
import { type AudioAnalysis, analyzeLevels, decodeLevels, encodeLevels, readWavLevels, sermonSilences } from "../../edit/analysis.ts";
import type { Boundaries } from "../../edit/boundaries.ts";
import { dbUsageSink, metered } from "../../ai/metered.ts";
import { AFTER_SERMON_SECONDS, findBenediction, settleClosing } from "../../edit/benediction.ts";
import { findSermon } from "../../edit/find-sermon.ts";
import { type CachedDecision, reviewPauses } from "../../edit/pause-review.ts";
import { appendClosing, type Pause, planEdit, readPauses } from "../../edit/plan.ts";
import { pickStart } from "../../edit/start-pick.ts";
import { localTranscriber, type TranscriptSegment } from "../../edit/transcriber.ts";
import {
  extractAudioArgs,
  measureLoudnessArgs,
  parseLoudness,
  ProcessError,
  probe,
  type RenderInput,
  renderEditArgs,
  renderTarget,
  run,
} from "../../media/ffmpeg.ts";
import { sermonKey } from "../../media/storage.ts";
import { NonRetryableError } from "../errors.ts";
import { enqueueYouTubeCopy } from "./youtube-copy.ts";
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
 * A step that fails the same way on every attempt (ffmpeg rejects a clip, the sermon is silent) fails the job
 * at once instead of re-running the whole pipeline first. Killed processes and aborts stay retryable.
 */
async function failsEveryTime<T>(what: string, fn: () => Promise<T>, signal: AbortSignal): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (signal.aborted || (err instanceof ProcessError && err.exitCode === null)) throw err;
    throw new NonRetryableError(`${what}: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
  }
}

/**
 * Raw service → edited master. Steps: extract audio, analyze it, find the sermon, plan the pause cuts,
 * measure loudness, render with the opening/closing clips.
 *
 * Safe to run twice: every output has a fixed key per revision and is overwritten, and the result is
 * committed only while the job's revision is still the sermon's current one. A job overtaken by a newer
 * edit (a nudge while it ran) discards its output instead of overwriting the newer result.
 */
async function runAutoEdit(job: ProcessingJob, ctx: JobContext) {
  const { db, storage, step, log, signal } = ctx;
  const payload = job.payload as unknown as AutoEditPayload;
  const [row] = await db.select().from(sermons).where(eq(sermons.id, job.sermonId));
  if (!row) throw new Error(`sermon ${job.sermonId} not found`);
  const sermon: Sermon = row;
  if (!sermon.rawStorageKey) throw new Error("sermon has no raw upload");
  if (sermon.editRevision !== payload.revision) return { superseded: true, revision: payload.revision };

  const key = (name: string) => sermonKey(sermon.churchId, sermon.id, name);
  const rawPath = storage.pathFor(sermon.rawStorageKey);
  const wavKey = key("work/audio16k.wav");
  const analysisKey = key("work/analysis.json");
  const levelsKey = key("work/levels.f32");
  const workDir = (await storage.prepareWrite(key("work/x"))).replace(/\/x$/, "");
  // Renders an earlier attempt left unfinished (its ffmpeg was stopped at startup, see reapOrphans).
  for await (const f of new Bun.Glob("master-r*.part-*.mp4").scan({ cwd: workDir })) await storage.remove(key(`work/${f}`));

  // 1–3: analysis and boundaries. A re-render after a nudge reuses them; a retry reuses the analysis.
  let analysis: AudioAnalysis;
  let boundaries: Boundaries;
  let detected: { startSeconds: number; endSeconds: number };
  let transcriberName: string | null = null;
  let startPick: StartPick | null = null;
  /** The benediction kept after the sermon, when one is found with something to leave out before it. */
  let closing: Closing | null = null;
  const reuse = !payload.reanalyze && sermon.analysisStorageKey && sermon.sermonStartSeconds != null && sermon.sermonEndSeconds != null;
  const retryReuse = !reuse && job.attempts > 1 && (await storage.exists(analysisKey)) && (await storage.exists(levelsKey));
  if (reuse) {
    for (const k of ["extract_audio", "analyze_audio", "detect_sermon"] as const) await step(k, "skipped", "Reused from the first edit");
    analysis = (await storage.file(sermon.analysisStorageKey!).json()) as AudioAnalysis;
    boundaries = { startSeconds: sermon.sermonStartSeconds!, endSeconds: sermon.sermonEndSeconds!, method: "manual" };
    detected = { startSeconds: sermon.detectedStartSeconds ?? boundaries.startSeconds, endSeconds: sermon.detectedEndSeconds ?? boundaries.endSeconds };
    // The benediction the full edit found stays, unless the nudged end now reaches it: then the pastor's end stands.
    closing = settleClosing(boundaries, sermon.closing ?? null).closing;
  } else {
    if (retryReuse) {
      for (const k of ["extract_audio", "analyze_audio"] as const) await step(k, "skipped", "Reused from the previous attempt");
      analysis = (await storage.file(analysisKey).json()) as AudioAnalysis;
    } else {
      await step("extract_audio", "running");
      await run("ffmpeg", extractAudioArgs(rawPath, await storage.prepareWrite(wavKey)), { signal });
      await step("extract_audio", "done", "16 kHz mono");

      await step("analyze_audio", "running");
      const levels = await readWavLevels(storage.pathFor(wavKey));
      analysis = analyzeLevels(levels);
      await storage.write(levelsKey, encodeLevels(levels));
      await storage.write(analysisKey, JSON.stringify(analysis));
      const secs = (kind: string) => analysis.timeline.filter((r) => r.kind === kind).reduce((n, r) => n + r.endSeconds - r.startSeconds, 0);
      await step("analyze_audio", "done", `${fmt(secs("speech"))} speech, ${fmt(secs("music"))} music, ${analysis.silences.length} silences`);
    }

    await step("detect_sermon", "running");
    const found = await findSermon({
      analysis,
      wavPath: (await storage.exists(wavKey)) ? storage.pathFor(wavKey) : null,
      workDir,
      transcriber: await localTranscriber(),
      signal,
      progress: (detail) => step("detect_sermon", "running", detail),
      log,
    });
    boundaries = found.boundaries;
    transcriberName = found.transcriberName;
    const transcript = found.transcript;
    // Where the message starts: past a welcome, announcements or an interview in the preacher's own voice (#38).
    // The words are the sermon's whole transcript, kept for the pause step too.
    if (boundaries.method !== "whole-recording") {
      const words = await sermonWords(ctx, {
        wavKey,
        cacheKey: key("work/sermon-words.json"),
        workDir,
        range: boundaries,
        progress: (detail) => step("detect_sermon", "running", detail),
      });
      if (words) {
        const backend = await ctx.ai();
        const model = backend ? metered(backend, dbUsageSink(db), { sermonId: sermon.id }) : null;
        if (model) await step("detect_sermon", "running", `Finding where the message begins with ${model.name}`);
        const picked = await pickStart(words, boundaries, model, {
          signal,
          onError: (err) => log("start pick failed; keeping the start the audio found", { error: err instanceof Error ? err.message : String(err) }),
        });
        if (picked) {
          boundaries = { ...boundaries, startSeconds: picked.startSeconds, notes: [...(boundaries.notes ?? []), picked.note] };
          startPick = picked.pick;
        }

        // The benediction closes the edit: read the rest of the service for it (communion, a song, then the blessing).
        const after = await sermonWords(ctx, {
          wavKey,
          cacheKey: key("work/after-sermon-words.json"),
          workDir,
          range: { startSeconds: boundaries.endSeconds, endSeconds: Math.min(analysis.durationSeconds, boundaries.endSeconds + AFTER_SERMON_SECONDS) },
          progress: () => step("detect_sermon", "running", "Listening for the benediction after the sermon"),
        });
        if (after && boundaries.endSeconds < analysis.durationSeconds - 1) {
          if (model) await step("detect_sermon", "running", `Finding the benediction with ${model.name}`);
          const found = await findBenediction(after, boundaries, model, {
            signal,
            onError: (err) => log("benediction pick failed; the blessing cues decide", { error: err instanceof Error ? err.message : String(err) }),
          });
          const settled = settleClosing(boundaries, found.closing);
          closing = settled.closing;
          boundaries = { ...boundaries, endSeconds: settled.endSeconds, notes: [...(boundaries.notes ?? []), found.note] };
        }
      }
    }
    detected = { startSeconds: boundaries.startSeconds, endSeconds: boundaries.endSeconds };
    await step(
      "detect_sermon",
      "done",
      boundaries.method === "whole-recording"
        ? "No clear sermon found; using the whole recording"
        : [`Sermon from ${fmt(boundaries.startSeconds)} to ${fmt(boundaries.endSeconds)}, ${transcript}`, ...(boundaries.notes ?? [])].join(". "),
    );
  }

  // 4: pauses, measured against the sermon's own levels (not the band's), read against its words so a sip of water
  // is not speech, then decided one by one by the model (keep, shorten or cut) with the words around each.
  await step("trim_pauses", "running");
  const levelsFile = storage.file(levelsKey);
  const silences = (await levelsFile.exists())
    ? sermonSilences(decodeLevels(await levelsFile.arrayBuffer()), boundaries.startSeconds, boundaries.endSeconds).silences
    : analysis.silences; // analysed before frame levels were kept
  const words = await sermonWords(ctx, {
    wavKey,
    cacheKey: key("work/sermon-words.json"),
    workDir,
    range: boundaries,
    progress: (detail) => step("trim_pauses", "running", detail),
  });
  const read = readPauses(silences, words);
  const noisesJoined = read.noisesJoined;
  // Which of them to keep, shorten or cut, read by the model with the words around each; the rules decide without it.
  const decisionsKey = key("work/pause-decisions.json");
  const cached = (await storage.exists(decisionsKey)) ? ((await storage.file(decisionsKey).json()) as CachedDecision[]) : [];
  const backend = words ? await ctx.ai() : null;
  const model = backend ? metered(backend, dbUsageSink(db), { sermonId: sermon.id }) : null;
  if (model) await step("trim_pauses", "running", `Reading the pauses with ${model.name}`);
  const review = await reviewPauses(read.pauses, words, boundaries, model, {
    timeline: analysis.timeline,
    cached,
    signal,
    onError: (err) => log("pause review failed; the rules decide those pauses", { error: err instanceof Error ? err.message : String(err) }),
  });
  if (review.decided.length) await storage.write(decisionsKey, JSON.stringify(review.decided));
  let plan = planEdit(review.pauses, boundaries.startSeconds, boundaries.endSeconds);
  // The benediction after the sermon: its own pauses shortened by the same rules, everything before it left out.
  let closingNote: string | null = null;
  if (closing) {
    const closingSilences = (await levelsFile.exists())
      ? sermonSilences(decodeLevels(await levelsFile.arrayBuffer()), closing.startSeconds, closing.endSeconds).silences
      : analysis.silences;
    const afterKey = key("work/after-sermon-words.json");
    const afterWords = (await storage.exists(afterKey)) ? ((await storage.file(afterKey).json()) as { words: TranscriptSegment[] }).words : null;
    const closingPlan = planEdit(readPauses(closingSilences, afterWords).pauses, closing.startSeconds, closing.endSeconds);
    plan = appendClosing(plan, closingPlan);
    closingNote = `ends on the benediction at ${fmt(closing.startSeconds)} (${Math.round(closing.endSeconds - closing.startSeconds)} s); left out ${fmt(closing.startSeconds - boundaries.endSeconds)} between the sermon and it`;
  }
  const ai = review.pauses.filter((p) => p.decision?.by === "ai");
  const count = (a: string) => ai.filter((p) => p.decision!.action === a).length;
  const why = (p: Pause) => p.decision!.reason.replace(/\.$/, "");
  await step(
    "trim_pauses",
    "done",
    [
      `${plan.pausesShortened} pauses shortened, ${plan.removedSeconds.toFixed(1)} s removed`,
      review.by === "ai" ? `${review.note}: ${count("keep")} kept, ${count("shorten")} shortened, ${count("cut")} cut` : review.note,
      ...plan.pausesKept.map((p) => `kept the ${Math.round(p.endSeconds - p.startSeconds)} s pause at ${fmt(p.startSeconds)}: ${p.decision ? why(p) : `after "${p.heldFor?.slice(0, 60)}"`}`),
      ...ai
        .filter((p) => p.decision!.action === "shorten")
        .map((p) => `left ${p.decision!.keepSeconds!.toFixed(1)} s of the ${Math.round(p.endSeconds - p.startSeconds)} s pause at ${fmt(p.startSeconds)}: ${why(p)}`),
      ...(noisesJoined ? [`${noisesJoined} short ${noisesJoined === 1 ? "sound" : "sounds"} with no words in ${noisesJoined === 1 ? "it" : "them"} cut with the pause around ${noisesJoined === 1 ? "it" : "them"}`] : []),
      ...(words ? [] : ["no transcript, so every sound counts as speech"]),
      ...(closingNote ? [closingNote] : []),
    ].join("; "),
  );

  // 5: loudness, measured on the trimmed sermon audio.
  await step("measure_loudness", "running");
  const measured = await failsEveryTime("measuring loudness", () => run("ffmpeg", measureLoudnessArgs(rawPath, plan), { signal }), signal);
  const loudness = await failsEveryTime("measuring loudness", async () => parseLoudness(measured.stderr), signal);
  await step("measure_loudness", "done", `${Number(loudness.input_i).toFixed(1)} LUFS → ${EDIT_RULES.loudnessLufs} LUFS`);

  // 6: render into a temporary file, checked, then moved into place: a stopped or doubled render never
  // leaves a broken master at the final key.
  await step("render", "running", "0%");
  const clips = await loadClips(ctx, sermon);
  const rawProbe = await probe(rawPath);
  const sermonSeconds = plan.keeps.reduce((n, k) => n + k.endSeconds - k.startSeconds, 0);
  const expected = sermonSeconds + (clips.opening?.durationSeconds ?? 0) + (clips.closing?.durationSeconds ?? 0);
  const masterKey = key(`master-r${payload.revision}.mp4`);
  const partKey = key(`work/master-r${payload.revision}.part-${crypto.randomUUID()}.mp4`);
  try {
    await failsEveryTime(
      "rendering",
      () =>
        run(
          "ffmpeg",
          renderEditArgs({
            raw: rawPath,
            plan,
            opening: clips.opening,
            closing: clips.closing,
            target: renderTarget(rawProbe.video),
            loudness,
            output: storage.pathFor(partKey),
          }),
          { signal, onProgress: (t) => void step("render", "running", `${Math.min(99, Math.floor((t / expected) * 100))}%`).catch(() => {}) },
        ),
      signal,
    );
    const master = await probe(storage.pathFor(partKey));
    if (!master.video || !master.hasAudio) throw new NonRetryableError("the rendered sermon is missing its video or audio track");
    // Each kept segment is cut to whole frames, so the drift grows with the number of cuts.
    const tolerance = 2 + 0.04 * plan.keeps.length;
    if (Math.abs(master.durationSeconds - expected) > tolerance) {
      throw new NonRetryableError(`rendered ${master.durationSeconds.toFixed(1)} s, expected ${expected.toFixed(1)} ± ${tolerance.toFixed(1)} s`);
    }
    await storage.move(partKey, masterKey);
    await step("render", "done", `${fmt(master.durationSeconds)} long`);
    return await commit(master.durationSeconds);
  } finally {
    await storage.remove(partKey);
  }

  async function commit(outputDurationSeconds: number) {
    // A re-render that kept the detected times is still "detected"; one that moved them is "manual".
    const moved = plan.startSeconds !== detected.startSeconds || boundaries.endSeconds !== detected.endSeconds;
    const report: EditReport = {
      revision: payload.revision,
      rawDurationSeconds: analysis.durationSeconds,
      sermonStartSeconds: plan.startSeconds,
      sermonEndSeconds: boundaries.endSeconds,
      boundaryMethod: reuse && !moved ? (sermon.boundaryMethod ?? "manual") : boundaries.method,
      transcriber: transcriberName,
      pausesShortened: plan.pausesShortened,
      pauseSecondsRemoved: plan.removedSeconds,
      inputLoudnessLufs: Number(loudness.input_i),
      targetLoudnessLufs: EDIT_RULES.loudnessLufs,
      openingClipSeconds: clips.opening?.durationSeconds ?? null,
      closingClipSeconds: clips.closing?.durationSeconds ?? null,
      outputDurationSeconds,
      closingStartSeconds: plan.closing?.startSeconds ?? null,
      closingEndSeconds: plan.closing?.endSeconds ?? null,
      closingKeptSeconds: plan.closing
        ? Math.round(plan.keeps.filter((k) => k.startSeconds >= plan.closing!.startSeconds - plan.startSeconds - 0.001).reduce((n, k) => n + k.endSeconds - k.startSeconds, 0) * 1000) / 1000
        : null,
    };
    const committed = await db
      .update(sermons)
      .set({
        status: "ready",
        masterStorageKey: masterKey,
        durationSeconds: outputDurationSeconds,
        sermonStartSeconds: plan.startSeconds,
        sermonEndSeconds: boundaries.endSeconds,
        detectedStartSeconds: detected.startSeconds,
        detectedEndSeconds: detected.endSeconds,
        boundaryMethod: reuse && !moved ? (sermon.boundaryMethod ?? "manual") : boundaries.method,
        // A nudge keeps the choices the full edit found; a full edit replaces them.
        ...(reuse ? {} : { startPick, closing }),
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
    // The suggested YouTube title and description for this edit, so they are ready on the publish page.
    await enqueueYouTubeCopy(db, sermon.id, payload.revision);
    return { ...report, masterKey };
  }
}

/**
 * A word-level transcript of [range] for reading its pauses, or null without a transcriber (the plan then treats
 * every sound as speech). Kept in `cacheKey`, so a re-render after a nudge inside the transcribed range does not
 * listen again.
 */
async function sermonWords(
  { storage, signal, log }: JobContext,
  opts: { wavKey: string; cacheKey: string; workDir: string; range: { startSeconds: number; endSeconds: number }; progress: (detail: string) => Promise<void> },
): Promise<TranscriptSegment[] | null> {
  const transcriber = await localTranscriber();
  if (!transcriber || !(await storage.exists(opts.wavKey))) return null;
  const { startSeconds, endSeconds } = opts.range;
  type Cached = { transcriber: string; startSeconds: number; endSeconds: number; words: TranscriptSegment[] };
  const cached = (await storage.exists(opts.cacheKey)) ? ((await storage.file(opts.cacheKey).json()) as Cached) : null;
  if (cached && cached.transcriber === transcriber.name && cached.startSeconds <= startSeconds && cached.endSeconds >= endSeconds) return cached.words;
  await opts.progress(`Listening to the pauses with ${transcriber.name}`);
  try {
    const words = await transcriber.transcribe(storage.pathFor(opts.wavKey), { startSeconds, endSeconds }, opts.workDir, {
      signal,
      granularity: "word",
      carryContext: false,
    });
    await storage.write(opts.cacheKey, JSON.stringify({ transcriber: transcriber.name, startSeconds, endSeconds, words } satisfies Cached));
    return words;
  } catch (err) {
    if (signal.aborted) throw err;
    log("transcriber failed; pauses read from the audio alone", { error: err instanceof Error ? err.message : String(err) });
    return null;
  }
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
