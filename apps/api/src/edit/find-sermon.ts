import type { AudioAnalysis } from "./analysis.ts";
import { type Boundaries, detectSermon, narrowToVoice, refineWithTranscript, snapToSentences } from "./boundaries.ts";
import type { Transcriber, TranscriptSegment } from "./transcriber.ts";
import { readVoiceTrack, voiceSpan } from "./voice.ts";

export interface FindSermonInput {
  analysis: AudioAnalysis;
  /** The 16 kHz WAV the analysis came from, or null when it is gone (then audio boundaries only). */
  wavPath: string | null;
  workDir: string;
  transcriber: Transcriber | null;
  signal?: AbortSignal;
  progress?: (detail: string) => Promise<void>;
  log?: (msg: string, data?: Record<string, unknown>) => void;
}

export interface FoundSermon {
  boundaries: Boundaries;
  /** The transcriber whose words placed the boundaries, or null. */
  transcriberName: string | null;
  /** How the transcript was used, for the step detail. */
  transcript: string;
}

/**
 * Where the sermon is in a raw service, in three passes:
 *
 * 1. Audio: the longest block of speech between worship songs (`detectSermon`).
 * 2. Voice: inside that block, the stretch in the preacher's voice, which drops the announcements, the offering,
 *    the introduction and the host's closing that share the block with the sermon (`voice.ts`).
 * 3. Transcript, when a local transcriber is installed: announcement and closing cues (`refineWithTranscript`),
 *    then both ends onto whole sentences, past any greeting (`snapToSentences`).
 *
 * Each pass only narrows or snaps what the one before found, and each is skipped when its input is missing.
 */
export async function findSermon({ analysis, wavPath, workDir, transcriber, signal, progress, log }: FindSermonInput): Promise<FoundSermon> {
  let boundaries = detectSermon(analysis);
  if (boundaries.method !== "audio" || !wavPath) {
    return { boundaries, transcriberName: null, transcript: wavPath ? "no transcriber installed, so audio only" : "audio only" };
  }

  await progress?.("Finding the preacher's voice");
  boundaries = narrowToVoice(boundaries, voiceSpan(await readVoiceTrack(wavPath, boundaries), boundaries));

  if (!transcriber) return { boundaries, transcriberName: null, transcript: "no transcriber installed, so audio only" };
  await progress?.(`Listening with ${transcriber.name}`);
  const clampRange = (a: number, b: number) => ({ startSeconds: Math.max(0, a), endSeconds: Math.min(analysis.durationSeconds, b) });
  const opts = { signal, carryContext: false };
  try {
    const segments: TranscriptSegment[] = [];
    for (const r of [
      clampRange(boundaries.startSeconds - 30, Math.min(boundaries.endSeconds, boundaries.startSeconds + 600)),
      clampRange(Math.max(boundaries.startSeconds, boundaries.endSeconds - 300), boundaries.endSeconds + 30),
    ]) {
      segments.push(...(await transcriber.transcribe(wavPath, r, workDir, opts)));
    }
    boundaries = refineWithTranscript(boundaries, segments, { silences: analysis.silences });

    const words: TranscriptSegment[] = [];
    for (const r of [
      clampRange(boundaries.startSeconds - 30, boundaries.startSeconds + 60),
      clampRange(boundaries.endSeconds - 60, boundaries.endSeconds + 30),
    ]) {
      words.push(...(await transcriber.transcribe(wavPath, r, workDir, { ...opts, granularity: "word" })));
    }
    boundaries = snapToSentences(boundaries, words, { music: analysis.timeline.filter((r) => r.kind === "music") });
    return { boundaries, transcriberName: transcriber.name, transcript: `checked against the transcript (${transcriber.name})` };
  } catch (err) {
    if (signal?.aborted) throw err;
    // The transcript only refines the boundaries: without it the edit still works.
    log?.("transcriber failed; using audio boundaries", { error: err instanceof Error ? err.message : String(err) });
    return { boundaries, transcriberName: null, transcript: "transcript unavailable, so audio only" };
  }
}
