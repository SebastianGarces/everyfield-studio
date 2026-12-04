import type { TimelineRegion } from "@studio/shared";

/**
 * Audio analysis of a raw service: which stretches are speech, music or silence, and where the pauses are.
 *
 * Works on 10 ms frames of 16 kHz mono PCM (the WAV the pipeline extracts). Per frame we keep loudness (dB)
 * only; everything else is derived from that:
 *
 * - Silence threshold: adaptive, between the recording's noise floor and its speech level, so a room hum
 *   or a hot mic does not break pause detection.
 * - Speech vs music: the "low short-time energy ratio" (LSTER), the share of frames in a 2 s window that sit
 *   below half the window's mean energy. Speech stops and starts several times a second (syllables, word
 *   gaps), so its LSTER is high; sung or played music is sustained, so its LSTER is low.
 */

export const FRAME_SECONDS = 0.01;
const SAMPLE_RATE = 16_000;
const FRAME_SAMPLES = SAMPLE_RATE * FRAME_SECONDS;
const SILENCE_FLOOR_DB = -80;

export interface FrameLevels {
  /** Loudness per 10 ms frame in dBFS, clamped at -80. */
  db: Float32Array;
}

export interface AudioAnalysis {
  durationSeconds: number;
  thresholdDb: number;
  timeline: TimelineRegion[];
  /** Every silence of at least `minSilenceSeconds`, in seconds of the raw recording. */
  silences: { startSeconds: number; endSeconds: number }[];
}

/** Read a 16-bit PCM WAV (as ffmpeg writes it) as a stream and reduce it to per-frame levels. */
export async function readWavLevels(path: string): Promise<FrameLevels> {
  const reader = Bun.file(path).stream().getReader();
  let header: Uint8Array = new Uint8Array(0);
  let dataStart = -1;
  const db: number[] = [];
  let sumSq = 0;
  let count = 0;
  let carry: number | null = null; // a lone byte split across chunks

  const pushSample = (s: number) => {
    const v = s / 32768;
    sumSq += v * v;
    if (++count === FRAME_SAMPLES) {
      db.push(toDb(Math.sqrt(sumSq / count)));
      sumSq = 0;
      count = 0;
    }
  };
  const consume = (bytes: Uint8Array) => {
    let i = 0;
    if (carry !== null && bytes.length > 0) {
      pushSample(((bytes[0]! << 8) | carry) << 16 >> 16);
      carry = null;
      i = 1;
    }
    for (; i + 1 < bytes.length; i += 2) pushSample(((bytes[i + 1]! << 8) | bytes[i]!) << 16 >> 16);
    if (i < bytes.length) carry = bytes[i]!;
  };

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (dataStart < 0) {
      header = concat(header, value);
      dataStart = findDataChunk(header);
      if (dataStart >= 0) consume(header.subarray(dataStart));
      continue;
    }
    consume(value);
  }
  if (dataStart < 0) throw new Error("not a PCM WAV file: no data chunk");
  if (count > 0) db.push(toDb(Math.sqrt(sumSq / count)));
  return { db: Float32Array.from(db) };
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}

/** Offset of the first sample after the RIFF `data` chunk header, or -1 if not seen yet. */
function findDataChunk(buf: Uint8Array): number {
  if (buf.length < 12) return -1;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let p = 12;
  while (p + 8 <= buf.length) {
    const id = String.fromCharCode(buf[p]!, buf[p + 1]!, buf[p + 2]!, buf[p + 3]!);
    const size = view.getUint32(p + 4, true);
    if (id === "data") return p + 8;
    p += 8 + size + (size % 2);
  }
  return -1;
}

function toDb(rms: number): number {
  return rms <= 0 ? SILENCE_FLOOR_DB : Math.max(SILENCE_FLOOR_DB, 20 * Math.log10(rms));
}

function percentile(sorted: Float32Array, p: number): number {
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(p * (sorted.length - 1))))]!;
}

/** Between the noise floor (5th percentile) and the speech level (90th), a third of the way up. */
export function silenceThreshold(db: Float32Array): number {
  if (db.length === 0) return -50;
  const sorted = Float32Array.from(db).sort();
  const floor = percentile(sorted, 0.05);
  const loud = percentile(sorted, 0.9);
  return Math.min(-25, Math.max(-65, floor + 0.35 * (loud - floor)));
}

export interface AnalyzeOptions {
  minSilenceSeconds?: number;
  /** Loud blips shorter than this (a click, a cough) do not break a silence. */
  blipSeconds?: number;
  lsterSpeech?: number;
}

export function analyzeLevels({ db }: FrameLevels, opts: AnalyzeOptions = {}): AudioAnalysis {
  const minSilence = opts.minSilenceSeconds ?? 0.5;
  const blipFrames = Math.round((opts.blipSeconds ?? 0.08) / FRAME_SECONDS);
  const lsterSpeech = opts.lsterSpeech ?? 0.15;
  const durationSeconds = db.length * FRAME_SECONDS;
  const thresholdDb = silenceThreshold(db);

  const silences = findSilences(db, thresholdDb, minSilence, blipFrames);
  const quiet = (i: number) => db[i]! < thresholdDb;

  // Quiet runs of 0.3 s or more are real silence; shorter dips are the gaps between syllables and words.
  const longSilence = new Uint8Array(db.length);
  for (let i = 0; i < db.length; ) {
    if (!quiet(i)) {
      i++;
      continue;
    }
    let j = i;
    while (j < db.length && quiet(j)) j++;
    if ((j - i) * FRAME_SECONDS >= 0.3) longSilence.fill(1, i, j);
    i = j;
  }

  // Labels every 0.25 s. Silence is judged on the 0.5 s around the point (sharp edges); speech vs music on
  // the 2 s around it, ignoring real silence so a pause next to a song never makes the song look like speech.
  const hop = 25;
  const half = 100;
  const linear = Float64Array.from(db, (d) => 10 ** (d / 20));
  const labels: TimelineRegion["kind"][] = [];
  for (let c = 0; c < db.length; c += hop) {
    let silentNear = 0;
    const na = Math.max(0, c - 25);
    const nb = Math.min(db.length, c + 25);
    for (let i = na; i < nb; i++) silentNear += longSilence[i]!;
    if (silentNear / (nb - na) >= 0.5) {
      labels.push("silence");
      continue;
    }
    const a = Math.max(0, c - half);
    const b = Math.min(db.length, c + half);
    let n = 0;
    let sum = 0;
    for (let i = a; i < b; i++) {
      if (longSilence[i]) continue;
      n++;
      sum += linear[i]!;
    }
    if (n < 30) {
      labels.push("silence");
      continue;
    }
    const halfMean = (sum / n) * 0.5;
    let low = 0;
    for (let i = a; i < b; i++) if (!longSilence[i] && (quiet(i) || linear[i]! < halfMean)) low++;
    labels.push(low / n >= lsterSpeech ? "speech" : "music");
  }
  const smoothed = medianSmooth(labels, 4);

  const timeline: TimelineRegion[] = [];
  for (let k = 0; k < smoothed.length; k++) {
    const kind = smoothed[k]!;
    const start = round(Math.max(0, (k * hop - hop / 2) * FRAME_SECONDS));
    const end = round(Math.min(durationSeconds, (k * hop + hop / 2) * FRAME_SECONDS));
    const last = timeline.at(-1);
    if (last && last.kind === kind) last.endSeconds = end;
    else timeline.push({ kind, startSeconds: start, endSeconds: end });
  }
  return { durationSeconds: round(durationSeconds), thresholdDb: round(thresholdDb), timeline, silences };
}

/** Runs of frames below the threshold, tolerating loud blips shorter than `blipFrames`. Frame 0 is at `offsetSeconds`. */
function findSilences(db: Float32Array, thresholdDb: number, minSilence: number, blipFrames: number, offsetSeconds = 0): AudioAnalysis["silences"] {
  const silences: AudioAnalysis["silences"] = [];
  const quiet = (i: number) => db[i]! < thresholdDb;
  let i = 0;
  while (i < db.length) {
    if (!quiet(i)) {
      i++;
      continue;
    }
    const start = i;
    let end = i; // one past the last quiet frame
    let j = i;
    while (j < db.length) {
      if (quiet(j)) {
        end = ++j;
        continue;
      }
      let k = j;
      while (k < db.length && !quiet(k) && k - j < blipFrames) k++;
      if (k < db.length && quiet(k)) {
        j = k; // a blip: the silence goes on
        continue;
      }
      break;
    }
    if ((end - start) * FRAME_SECONDS >= minSilence) {
      silences.push({ startSeconds: round(offsetSeconds + start * FRAME_SECONDS), endSeconds: round(offsetSeconds + end * FRAME_SECONDS) });
    }
    i = end;
  }
  return silences;
}

/**
 * The pauses inside [start, end], with a threshold from the sermon's own levels. The whole-service threshold
 * sits between the room's floor and the band, so soft-spoken preaching can fall under it; the sermon's own
 * floor and speech level put the line where its pauses are.
 */
export function sermonSilences(levels: FrameLevels, startSeconds: number, endSeconds: number, opts: AnalyzeOptions = {}): {
  thresholdDb: number;
  silences: AudioAnalysis["silences"];
} {
  const a = Math.max(0, Math.floor(startSeconds / FRAME_SECONDS));
  const b = Math.min(levels.db.length, Math.ceil(endSeconds / FRAME_SECONDS));
  const window = levels.db.subarray(a, b);
  const thresholdDb = silenceThreshold(window);
  const blipFrames = Math.round((opts.blipSeconds ?? 0.08) / FRAME_SECONDS);
  return { thresholdDb: round(thresholdDb), silences: findSilences(window, thresholdDb, opts.minSilenceSeconds ?? 0.5, blipFrames, a * FRAME_SECONDS) };
}

/** Frame levels as a little-endian float32 file next to analysis.json, so a re-render can re-measure pauses. */
export const encodeLevels = (levels: FrameLevels) => new Uint8Array(levels.db.buffer, levels.db.byteOffset, levels.db.byteLength);
export const decodeLevels = (bytes: ArrayBuffer): FrameLevels => ({ db: new Float32Array(bytes) });

/** Majority vote over ±radius neighbours, so one odd window does not split a region. */
function medianSmooth<T extends string>(labels: T[], radius: number): T[] {
  return labels.map((_, i) => {
    const counts = new Map<T, number>();
    for (let j = Math.max(0, i - radius); j <= Math.min(labels.length - 1, i + radius); j++) {
      counts.set(labels[j]!, (counts.get(labels[j]!) ?? 0) + 1);
    }
    let best = labels[i]!;
    for (const [k, n] of counts) if (n > (counts.get(best) ?? 0)) best = k;
    return best;
  });
}

const round = (n: number) => Math.round(n * 1000) / 1000;
