/**
 * Who is talking: a per-second voice print of the raw service, used to find where the preacher starts and stops.
 *
 * Loudness alone cannot tell the preacher from the host who reads the announcements, introduces him and closes
 * the service afterwards: on real full services all of that is one unbroken stretch of speech, so the sermon
 * came out with ten minutes of announcements before it and the host's closing after it. Every voice (and every
 * microphone) colours speech differently, and a band and singers differ again, so the shape of the spectrum
 * tells them apart.
 *
 * Per second: the average shape of the log-mel spectrum (24 bands, 80 Hz–7 kHz) over the frames with sound,
 * each frame normalised to its own mean so loudness does not count, only timbre. The preacher's print is the
 * median over the middle of the speech block, which in a service is always him. The sermon is the stretch around
 * that middle where the voice keeps matching it.
 *
 * Measured on two public 2-hour services: the preacher sits at 0.2–0.5 from his own print, the hosts at
 * 0.8–1.7 and the band at 0.9–2.1. Computing the prints takes about 3 s for 2 hours of audio.
 */

export const VOICE_BANDS = 24;
const SAMPLE_RATE = 16_000;
const FFT_SIZE = 512;
const HOP = 320; // 20 ms: 50 frames a second is plenty for an average
const FRAMES_PER_SECOND = SAMPLE_RATE / HOP;
/** Frames quieter than this carry no voice (room tone between words). */
const SOUND_DB = -45;
/** A second with fewer sounding frames than this has no print. */
const MIN_FRAMES = 15;

export interface VoiceTrack {
  /** Second 0 of `prints` in the recording. */
  startSeconds: number;
  /** One print per second, or null where the second is mostly silent. */
  prints: (Float32Array | null)[];
}

/** Voice prints for [startSeconds, endSeconds] of a 16 kHz mono 16-bit WAV, read in one-minute pieces. */
export async function readVoiceTrack(wavPath: string, range: { startSeconds: number; endSeconds: number }): Promise<VoiceTrack> {
  const file = Bun.file(wavPath);
  const header = new Uint8Array(await file.slice(0, 4096).arrayBuffer());
  const dataStart = findDataChunk(header);
  if (dataStart < 0) throw new Error("not a PCM WAV file: no data chunk in the first 4 KiB");
  const totalSeconds = Math.floor((file.size - dataStart) / 2 / SAMPLE_RATE);
  const from = Math.max(0, Math.floor(range.startSeconds));
  const to = Math.min(totalSeconds, Math.ceil(range.endSeconds));
  const prints: (Float32Array | null)[] = [];
  const fb = melFilterbank();
  const fft = makeFft(FFT_SIZE);
  const CHUNK = 60;
  for (let s = from; s < to; s += CHUNK) {
    const secs = Math.min(CHUNK, to - s);
    // One extra FFT window of samples so the last frame of the piece is whole.
    const a = dataStart + s * SAMPLE_RATE * 2;
    const b = Math.min(file.size, a + (secs * SAMPLE_RATE + FFT_SIZE) * 2);
    const bytes = await file.slice(a, b).arrayBuffer();
    const pcm = new Int16Array(bytes, 0, Math.floor(bytes.byteLength / 2));
    for (let k = 0; k < secs; k++) prints.push(printOfSecond(pcm, k * SAMPLE_RATE, fb, fft));
  }
  return { startSeconds: from, prints };
}

function printOfSecond(pcm: Int16Array, offset: number, fb: Filterbank, fft: Fft): Float32Array | null {
  // Every sounding frame counts, the gaps between words included. Printing only the loud frames was tried: it
  // made an altar call over the band's pad match the preacher, but it also made the closing song match him
  // (he sang along on his microphone), which put 12 s of the song into the sermon.
  const acc = new Float64Array(VOICE_BANDS);
  const band = new Float64Array(VOICE_BANDS);
  let n = 0;
  for (let f = 0; f < FRAMES_PER_SECOND; f++) {
    const o = offset + f * HOP;
    if (o + FFT_SIZE > pcm.length) break;
    let energy = 0;
    for (let i = 0; i < FFT_SIZE; i++) {
      const v = pcm[o + i]! / 32768;
      fft.re[i] = v * fb.window[i]!;
      fft.im[i] = 0;
      energy += v * v;
    }
    if (10 * Math.log10(energy / FFT_SIZE + 1e-12) < SOUND_DB) continue;
    fft.run();
    let mean = 0;
    for (let k = 0; k < VOICE_BANDS; k++) {
      let p = 0;
      for (let j = fb.lo[k]!; j <= fb.hi[k]!; j++) p += fft.re[j]! * fft.re[j]! + fft.im[j]! * fft.im[j]!;
      band[k] = Math.log(p + 1e-9);
      mean += band[k]!;
    }
    mean /= VOICE_BANDS;
    for (let k = 0; k < VOICE_BANDS; k++) acc[k]! += band[k]! - mean;
    n++;
  }
  if (n < MIN_FRAMES) return null;
  return Float32Array.from(acc, (x) => x / n);
}

export interface VoiceSpanOptions {
  /** Prints are averaged over this many seconds around each second (a word or two is not a voice). */
  smoothSeconds?: number;
  /** The middle share of the block the preacher's print is taken from. */
  coreShare?: number;
  /** A second matches when its distance is within this multiple of the core's median distance. */
  matchFactor?: number;
  /** Share of matching seconds is measured over this window, centred on each second. */
  windowSeconds?: number;
  /** The span's edge is a matching second where at least this share of the window matches. */
  minMatchShare?: number;
  /** Below this share the voice is absent; absent for `goneSeconds` in a row, the walk stops. */
  lowMatchShare?: number;
  goneSeconds?: number;
}

export interface VoiceSpan {
  startSeconds: number;
  endSeconds: number;
  /** Median distance of the preacher's own seconds from his print, and the match threshold used. */
  coreDistance: number;
  threshold: number;
}

/**
 * The stretch of `block` spoken by the voice at its middle. Grows outward from the middle while most sounding
 * seconds match that voice, so applause, a laugh or a shouted line does not end it, and a minute of someone
 * else does. Null when there are too few prints to judge.
 */
export function voiceSpan(track: VoiceTrack, block: { startSeconds: number; endSeconds: number }, opts: VoiceSpanOptions = {}): VoiceSpan | null {
  const smooth = opts.smoothSeconds ?? 5;
  const coreShare = opts.coreShare ?? 0.4;
  const matchFactor = opts.matchFactor ?? 2;
  const halfWindow = Math.floor((opts.windowSeconds ?? 30) / 2);
  const minShare = opts.minMatchShare ?? 0.5;
  const lowShare = opts.lowMatchShare ?? 0.3;
  const goneSeconds = opts.goneSeconds ?? 90;

  const idx = (t: number) => Math.floor(t - track.startSeconds);
  const a = Math.max(0, idx(block.startSeconds));
  const b = Math.min(track.prints.length, idx(block.endSeconds));
  if (b - a < 60) return null;

  // Smoothed prints over the block.
  const half = Math.floor(smooth / 2);
  const smoothed: (Float32Array | null)[] = [];
  for (let i = a; i < b; i++) {
    const acc = new Float32Array(VOICE_BANDS);
    let n = 0;
    for (let j = Math.max(a, i - half); j <= Math.min(b - 1, i + half); j++) {
      const p = track.prints[j];
      if (!p) continue;
      for (let k = 0; k < VOICE_BANDS; k++) acc[k]! += p[k]!;
      n++;
    }
    smoothed.push(track.prints[i] && n >= Math.ceil(smooth / 2) ? acc.map((x) => x / n) : null);
  }

  const len = b - a;
  const coreFrom = Math.floor((len * (1 - coreShare)) / 2);
  const coreTo = Math.ceil((len * (1 + coreShare)) / 2);
  const core = smoothed.slice(coreFrom, coreTo).filter((p): p is Float32Array => p !== null);
  if (core.length < 30) return null;
  const profile = new Float32Array(VOICE_BANDS);
  for (let k = 0; k < VOICE_BANDS; k++) profile[k] = median(core.map((p) => p[k]!));
  const dist = (p: Float32Array) => {
    let d = 0;
    for (let k = 0; k < VOICE_BANDS; k++) d += (p[k]! - profile[k]!) ** 2;
    return Math.sqrt(d / VOICE_BANDS);
  };
  const coreDistance = median(core.map(dist));
  const threshold = matchFactor * coreDistance;
  // 1 = matches, 0 = someone or something else, -1 = no sound.
  const match = smoothed.map((p) => (p ? (dist(p) <= threshold ? 1 : 0) : -1));

  // Share of sounding seconds that match, centred on each second; null where nothing sounds.
  const share: (number | null)[] = match.map((_, i) => {
    let yes = 0;
    let sounding = 0;
    for (let j = Math.max(0, i - halfWindow); j <= Math.min(len - 1, i + halfWindow); j++) {
      if (match[j] === -1) continue;
      sounding++;
      yes += match[j]!;
    }
    return sounding < 5 ? null : yes / sounding;
  });
  // Walk outward from the middle. A dip (a quote read in another voice, the band under an altar call) is
  // crossed; the walk stops only once the voice has been mostly absent for `goneSeconds`. The span ends at the
  // last second that both matches and sits where the voice still dominates.
  const walk = (from: number, dir: 1 | -1) => {
    let edge = from;
    let low = 0;
    for (let i = from; i >= 0 && i < len; i += dir) {
      const s = share[i] ?? null;
      if (s === null) continue;
      if (s < lowShare) {
        if (++low >= goneSeconds) break;
        continue;
      }
      low = 0;
      if (match[i] === 1 && s >= minShare) edge = i;
    }
    return edge;
  };
  let lo = walk(coreFrom, -1);
  let hi = walk(coreTo - 1, 1);
  // The window test stops about half a window inside the change of voice; finish the walk one matching second
  // at a time, across gaps of up to `gap` seconds (a breath, a word the print misses).
  const gap = 3;
  const nextMatch = (from: number, dir: 1 | -1) => {
    for (let j = from + dir; Math.abs(j - from) <= gap && j >= 0 && j < len; j += dir) if (match[j] === 1) return j;
    return -1;
  };
  for (let j = nextMatch(lo, -1); j >= 0; j = nextMatch(lo, -1)) lo = j;
  for (let j = nextMatch(hi, 1); j >= 0; j = nextMatch(hi, 1)) hi = j;
  // Smoothing blends the edge seconds with the other voice, which leaves the span 2–3 s short at each end.
  // The last few seconds are placed on the raw one-second prints, judged against the raw core's own spread.
  const raw = (i: number) => track.prints[a + i] ?? null;
  const rawCore = track.prints.slice(a + coreFrom, a + coreTo).filter((p): p is Float32Array => p !== null && p !== undefined);
  const rawThreshold = matchFactor * median(rawCore.map(dist));
  const rawMatch = (i: number) => {
    const p = raw(i);
    return p !== null && dist(p) <= rawThreshold;
  };
  for (let k = 0; k < half + 1 && lo > 0 && rawMatch(lo - 1); k++) lo--;
  for (let k = 0; k < half + 1 && hi < len - 1 && rawMatch(hi + 1); k++) hi++;
  return {
    startSeconds: track.startSeconds + a + lo,
    endSeconds: track.startSeconds + a + hi + 1,
    coreDistance: round(coreDistance),
    threshold: round(threshold),
  };
}

interface Filterbank {
  lo: Int32Array;
  hi: Int32Array;
  window: Float64Array;
}

function melFilterbank(): Filterbank {
  const mel = (f: number) => 2595 * Math.log10(1 + f / 700);
  const imel = (m: number) => 700 * (10 ** (m / 2595) - 1);
  const lo = new Int32Array(VOICE_BANDS);
  const hi = new Int32Array(VOICE_BANDS);
  const edges = Array.from({ length: VOICE_BANDS + 2 }, (_, i) => imel(mel(80) + ((mel(7000) - mel(80)) * i) / (VOICE_BANDS + 1)));
  const bin = (f: number) => Math.floor((f / SAMPLE_RATE) * FFT_SIZE);
  for (let k = 0; k < VOICE_BANDS; k++) {
    lo[k] = bin(edges[k]!);
    hi[k] = Math.max(lo[k]!, bin(edges[k + 2]!));
  }
  const window = Float64Array.from({ length: FFT_SIZE }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FFT_SIZE - 1)));
  return { lo, hi, window };
}

interface Fft {
  re: Float64Array;
  im: Float64Array;
  run(): void;
}

/** In-place radix-2 FFT with precomputed bit reversal and twiddles. */
function makeFft(n: number): Fft {
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  const rev = new Uint32Array(n);
  for (let i = 0, j = 0; i < n; i++) {
    rev[i] = j;
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
  }
  const cos = Float64Array.from({ length: n / 2 }, (_, k) => Math.cos((-2 * Math.PI * k) / n));
  const sin = Float64Array.from({ length: n / 2 }, (_, k) => Math.sin((-2 * Math.PI * k) / n));
  return {
    re,
    im,
    run() {
      for (let i = 0; i < n; i++) {
        const j = rev[i]!;
        if (i < j) {
          const tr = re[i]!;
          re[i] = re[j]!;
          re[j] = tr;
          const ti = im[i]!;
          im[i] = im[j]!;
          im[j] = ti;
        }
      }
      for (let size = 2; size <= n; size <<= 1) {
        const halfSize = size >> 1;
        const step = n / size;
        for (let i = 0; i < n; i += size) {
          for (let k = 0; k < halfSize; k++) {
            const wr = cos[k * step]!;
            const wi = sin[k * step]!;
            const p = i + k;
            const q = p + halfSize;
            const xr = re[q]! * wr - im[q]! * wi;
            const xi = re[q]! * wi + im[q]! * wr;
            re[q] = re[p]! - xr;
            im[q] = im[p]! - xi;
            re[p] = re[p]! + xr;
            im[p] = im[p]! + xi;
          }
        }
      }
    },
  };
}

/** Offset of the first sample after the RIFF `data` chunk header, or -1. */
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

function median(xs: number[]): number {
  const s = [...xs].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)] ?? 0;
}

const round = (n: number) => Math.round(n * 1000) / 1000;
