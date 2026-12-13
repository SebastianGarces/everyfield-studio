import type { OrderConfidence } from "@studio/shared";

/**
 * Putting a recording's files back in order (a camera splits a long recording into chapters; a volunteer
 * hands them over in any order). Pure functions: the facts come from ffprobe, the file name, the browser's
 * file date and the seam checks in `seams.ts`.
 *
 * Signals, strongest first:
 *   1. the camera clock: `creation_time`, then the start `timecode`;
 *   2. the camera's file numbering in the name (C0001, MVI_0012, GX010045 chapters);
 *   3. the file's modified date (the weakest: copying a file often resets it).
 * The seams are always checked: the last frame of one file against the first frame of the next, and the
 * sound at the start of one file against the end of another (cross-correlation finds an overlap, which the
 * join trims). Seams that decisively chain every file outrank the file numbering and dates; they never
 * outrank the camera clock, which only gets flagged.
 */

export interface PartFacts {
  id: string;
  name: string;
  durationSeconds: number;
  /** Camera clock, ms since epoch (`creation_time`), or null. */
  createdAtMs: number | null;
  /** Start timecode in seconds of the day, or null. */
  timecodeSeconds: number | null;
  /** The file's modified time as the browser saw it, or null. */
  modifiedAtMs: number | null;
}

/** What the seams say about "file j comes right after file i", for every ordered pair. */
export interface SeamEvidence {
  /** Mean absolute difference (0–255) between i's last frame and j's first frame; null if unreadable. */
  picture: (number | null)[][];
  /**
   * How much each file's picture changes from one frame to the next at its start and its end (the same
   * measure between its own first two and last two frames): what a seam inside one shot looks like.
   */
  motion: { start: (number | null)[]; end: (number | null)[] };
  /** Seconds at the start of j that repeat the end of i (found by cross-correlation), or null. */
  overlap: (OverlapMatch | null)[][];
}

export interface OverlapMatch {
  seconds: number;
  /** Normalized cross-correlation at the match, 0–1. */
  correlation: number;
}

export interface OrderedPart {
  id: string;
  name: string;
  durationSeconds: number;
  confidence: OrderConfidence;
  reason: string;
  /** Seconds at the start of this file that repeat the previous one: the join trims them from the previous file. */
  overlapSeconds: number;
  /** Seconds between the previous file's end and this one's start by the camera clock (negative: overlap), or null. */
  gapSeconds: number | null;
}

export interface OrderResult {
  parts: OrderedPart[];
  confidence: OrderConfidence;
  /** One sentence on how the order was found. */
  summary: string;
}

// ---------------------------------------------------------------------------------------------------------
// Signals

/** Camera numbering as a sortable key, or null when the name has no number. */
export function cameraNumber(name: string): { key: number[]; skeleton: string; label: string } | null {
  const stem = name.replace(/\.[^.]+$/, "");
  // GoPro HERO6 and later: GH010045 = chapter 1 of video 0045 (also GX, GL). Older models name the first
  // chapter GOPR0045 and the second GP010045.
  const gopro = /^G([HXLP])(\d{2})(\d{4})$/i.exec(stem);
  if (gopro) {
    const chapter = Number(gopro[2]) + (gopro[1]!.toUpperCase() === "P" ? 1 : 0);
    return { key: [Number(gopro[3]), chapter], skeleton: "gopro", label: `video ${gopro[3]}, chapter ${chapter}` };
  }
  const goproFirst = /^GOPR(\d{4})$/i.exec(stem);
  if (goproFirst) return { key: [Number(goproFirst[1]), 1], skeleton: "gopro", label: `video ${goproFirst[1]}, chapter 1` };
  // Everything else (C0001, MVI_0012, DJI_0003, "Sermon part 2"): every run of digits, compared as numbers.
  const runs = stem.match(/\d+/g);
  if (!runs) return null;
  return { key: runs.map(Number), skeleton: stem.replace(/\d+/g, "#").toLowerCase(), label: runs.at(-1)! };
}

/** `HH:MM:SS:FF` (or `;FF` drop-frame) at `fps` → seconds of the day. */
export function parseTimecode(tc: string | null | undefined, fps: number): number | null {
  const m = tc ? /^(\d{1,2}):(\d{2}):(\d{2})[:;.](\d{2,3})$/.exec(tc.trim()) : null;
  if (!m || !(fps > 0)) return null;
  const [h, min, s, f] = m.slice(1).map(Number) as [number, number, number, number];
  return h * 3600 + min * 60 + s + f / Math.round(fps);
}

/** A camera clock that was never set (1970, 2000-01-01, ...) says nothing. */
export function parseCreationTime(value: string | null | undefined): number | null {
  const ms = value ? Date.parse(value) : Number.NaN;
  return Number.isFinite(ms) && new Date(ms).getUTCFullYear() >= 2005 ? ms : null;
}

const compareKeys = (a: number[], b: number[]) => {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? -1) - (b[i] ?? -1);
    if (d !== 0) return d;
  }
  return 0;
};

type SignalName = "clock" | "timecode" | "numbering" | "modified";

interface Signal {
  name: SignalName;
  /** One comparable key per file; the signal is used only when every file has one. */
  keys: number[][];
}

function signals(parts: PartFacts[]): Signal[] {
  const out: Signal[] = [];
  const all = <T>(xs: (T | null)[]): xs is T[] => xs.every((x) => x !== null);
  const created = parts.map((p) => p.createdAtMs);
  if (all(created)) out.push({ name: "clock", keys: created.map((v) => [v]) });
  const tc = parts.map((p) => p.timecodeSeconds);
  if (all(tc)) out.push({ name: "timecode", keys: tc.map((v) => [v]) });
  const nums = parts.map((p) => cameraNumber(p.name));
  if (all(nums) && new Set(nums.map((n) => n.skeleton)).size === 1) out.push({ name: "numbering", keys: nums.map((n) => n.key) });
  const mod = parts.map((p) => p.modifiedAtMs);
  if (all(mod)) out.push({ name: "modified", keys: mod.map((v) => [v]) });
  return out;
}

/** True when the signal puts every file at a distinct place. */
const isComplete = (s: Signal) => new Set(s.keys.map((k) => k.join(","))).size === s.keys.length;

/** Whether the signal says a comes before b: 1 yes, -1 no, 0 tie or no signal. */
const says = (s: Signal | undefined, a: number, b: number) => (s ? Math.sign(-compareKeys(s.keys[a]!, s.keys[b]!)) : 0);

// ---------------------------------------------------------------------------------------------------------
// Seams

/** Mean absolute difference between two same-size grayscale frames. */
export function pictureDifference(a: Uint8Array, b: Uint8Array): number {
  if (a.length !== b.length || a.length === 0) return Number.NaN;
  let s = 0;
  for (let i = 0; i < a.length; i++) s += Math.abs(a[i]! - b[i]!);
  return s / a.length;
}

/**
 * The picture continues across a seam when the jump is at most this many times the files' own frame-to-frame
 * motion there. On the Nov 29 service (64×36 gray) the files move 0–0.5 a frame, true seams jump 0.46–0.64
 * and the closest wrong pairing jumps 1.71.
 */
const PICTURE_CONTINUES = 3;
/** Motion floor: a still shot (duplicated frames) still has a little encoder noise. */
const MOTION_FLOOR = 0.3;
/** And the match must stand out: at most this fraction of the next-best alternative. */
const PICTURE_MARGIN = 0.5;
/** Cross-correlation this high is the same sound, not a lookalike. */
export const OVERLAP_MIN_CORRELATION = 0.85;

/**
 * Seconds at the start of `head` (the start of one file) that repeat the end of `tail` (the last seconds of
 * another), by normalized cross-correlation of a short probe from the head against every position in the
 * tail. The probe skips the head's first 0.1 s: an AAC stream cut mid-recording fades in from silence there.
 * The match must be the only one: a sound that repeats (a steady tone, a hum, a held chord) matches the probe
 * at many places in the tail, which says nothing about where the head starts.
 */
export function findOverlap(tail: Float32Array, head: Float32Array, rate: number, opts: { probeSeconds?: number; skipSeconds?: number } = {}): OverlapMatch | null {
  const skip = Math.round((opts.skipSeconds ?? 0.1) * rate);
  const q = Math.round((opts.probeSeconds ?? 1.5) * rate);
  if (head.length < skip + q || tail.length < q) return null;
  const probe = head.subarray(skip, skip + q);
  const probeEnergy = probe.reduce((s, v) => s + v * v, 0);
  if (probeEnergy / q < 1e-6) return null; // silence matches anything

  const corr = crossCorrelate(tail, probe);
  // Energy of each window of the tail, by prefix sums.
  const prefix = new Float64Array(tail.length + 1);
  for (let i = 0; i < tail.length; i++) prefix[i + 1] = prefix[i]! + tail[i]! * tail[i]!;
  const nccAt = (tau: number) => {
    const e = prefix[tau + q]! - prefix[tau]!;
    return e / q < 1e-6 ? 0 : corr[tau]! / Math.sqrt(e * probeEnergy);
  };
  let best = { tau: -1, ncc: 0 };
  for (let tau = 0; tau + q <= tail.length; tau++) {
    const ncc = nccAt(tau);
    if (ncc > best.ncc) best = { tau, ncc };
  }
  if (best.tau < 0 || best.ncc < OVERLAP_MIN_CORRELATION) return null;
  // Anywhere at least a probe's length away from the match, the sound must not match as well.
  for (let tau = 0; tau + q <= tail.length; tau++) {
    if (Math.abs(tau - best.tau) >= q && nccAt(tau) >= OVERLAP_MIN_CORRELATION) return null;
  }
  // The head's sample `skip` is the tail's sample `tau`: the head starts (tail.length - tau + skip) samples before the tail ends.
  return { seconds: (tail.length - best.tau + skip) / rate, correlation: Math.min(1, best.ncc) };
}

/** c[tau] = Σ x[tau + n]·y[n] for every tau, by FFT. */
function crossCorrelate(x: Float32Array, y: Float32Array): Float64Array {
  let n = 1;
  while (n < x.length + y.length) n <<= 1;
  const xr = new Float64Array(n);
  const xi = new Float64Array(n);
  const yr = new Float64Array(n);
  const yi = new Float64Array(n);
  xr.set(x);
  yr.set(y);
  fft(xr, xi, false);
  fft(yr, yi, false);
  for (let k = 0; k < n; k++) {
    // X · conj(Y)
    const re = xr[k]! * yr[k]! + xi[k]! * yi[k]!;
    const im = xi[k]! * yr[k]! - xr[k]! * yi[k]!;
    xr[k] = re;
    xi[k] = im;
  }
  fft(xr, xi, true);
  return xr.subarray(0, x.length);
}

/** In-place iterative radix-2 FFT; `inverse` also divides by n. */
function fft(re: Float64Array, im: Float64Array, inverse: boolean): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j]!, re[i]!];
      [im[i], im[j]] = [im[j]!, im[i]!];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = ((inverse ? 2 : -2) * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k;
        const b = a + len / 2;
        const tr = re[b]! * cr - im[b]! * ci;
        const ti = re[b]! * ci + im[b]! * cr;
        re[b] = re[a]! - tr;
        im[b] = im[a]! - ti;
        re[a] = re[a]! + tr;
        im[a] = im[a]! + ti;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
  if (inverse) for (let i = 0; i < n; i++) re[i] = re[i]! / n;
}

type Link = { kind: "overlap"; seconds: number } | { kind: "picture"; difference: number };

/**
 * A seam that decisively says j follows i: the sound overlaps, or the picture carries on and no other pairing
 * involving i's end or j's start comes close.
 */
export function decisiveLink(seams: SeamEvidence, i: number, j: number): Link | null {
  const o = seams.overlap[i]?.[j];
  if (o) return { kind: "overlap", seconds: o.seconds };
  const d = seams.picture[i]?.[j];
  if (d == null || !Number.isFinite(d) || d > PICTURE_CONTINUES * motionAt(seams, i, j)) return null;
  const n = seams.picture.length;
  const alternatives: number[] = [];
  for (let k = 0; k < n; k++) {
    if (k !== i && k !== j) {
      alternatives.push(seams.picture[i]![k] ?? Number.POSITIVE_INFINITY);
      alternatives.push(seams.picture[k]![j] ?? Number.POSITIVE_INFINITY);
    }
  }
  alternatives.push(seams.picture[j]![i] ?? Number.POSITIVE_INFINITY);
  const next = Math.min(...alternatives.map((v) => (Number.isFinite(v) ? v : Number.POSITIVE_INFINITY)));
  return d <= PICTURE_MARGIN * next ? { kind: "picture", difference: d } : null;
}

/** The frame-to-frame motion either side of the seam "j right after i". */
function motionAt(seams: SeamEvidence, i: number, j: number): number {
  const m = [seams.motion.end[i], seams.motion.start[j]].filter((v): v is number => v != null && Number.isFinite(v));
  return Math.max(MOTION_FLOOR, m.length ? m.reduce((a, b) => a + b, 0) / m.length : 1);
}

/**
 * Cost of "j right after i": 0 for a sound overlap, else the picture jump in units of the motion there (a
 * seam inside one shot costs about 1; unreadable counts as unlike).
 */
function seamCost(seams: SeamEvidence, i: number, j: number): number {
  if (seams.overlap[i]?.[j]) return 0;
  const d = seams.picture[i]?.[j];
  return d != null && Number.isFinite(d) ? d / motionAt(seams, i, j) : 1000;
}

/**
 * The cheapest chain through every file (Held–Karp), where `rank[i]` constrains the order: a file can only
 * be placed once every file of a lower rank is. Equal ranks are free to swap. Past 14 files, a greedy chain.
 */
export function cheapestChain(n: number, cost: (i: number, j: number) => number, rank: number[] = new Array(n).fill(0)): number[] {
  if (n <= 1) return n ? [0] : [];
  const allowed = (mask: number, j: number) => {
    if (mask & (1 << j)) return false;
    for (let k = 0; k < n; k++) if (rank[k]! < rank[j]! && !(mask & (1 << k))) return false;
    return true;
  };
  if (n > 14) {
    // Greedy, with a plain array of placed files: a 32-bit mask would wrap past 31 files.
    const order: number[] = [];
    const placed = new Array<boolean>(n).fill(false);
    const free = (j: number) => !placed[j] && rank.every((r, k) => placed[k] || r >= rank[j]!);
    while (order.length < n) {
      const last = order.at(-1);
      let best = -1;
      for (let j = 0; j < n; j++) {
        if (!free(j)) continue;
        if (best < 0 || (last !== undefined && cost(last, j) < cost(last, best))) best = j;
      }
      order.push(best);
      placed[best] = true;
    }
    return order;
  }
  const size = 1 << n;
  const dp = new Float64Array(size * n).fill(Number.POSITIVE_INFINITY);
  const from = new Int8Array(size * n).fill(-1);
  for (let j = 0; j < n; j++) if (allowed(0, j)) dp[(1 << j) * n + j] = 0;
  for (let mask = 1; mask < size; mask++) {
    for (let last = 0; last < n; last++) {
      const here = dp[mask * n + last]!;
      if (!Number.isFinite(here)) continue;
      for (let j = 0; j < n; j++) {
        if (!allowed(mask, j)) continue;
        const next = mask | (1 << j);
        const c = here + cost(last, j);
        if (c < dp[next * n + j]!) {
          dp[next * n + j] = c;
          from[next * n + j] = last;
        }
      }
    }
  }
  const full = size - 1;
  let last = 0;
  for (let j = 1; j < n; j++) if (dp[full * n + j]! < dp[full * n + last]!) last = j;
  const order: number[] = [];
  for (let mask = full; last >= 0; ) {
    order.push(last);
    const prev = from[mask * n + last]!;
    mask &= ~(1 << last);
    last = prev;
  }
  return order.reverse();
}

// ---------------------------------------------------------------------------------------------------------
// Gaps by the camera clock

/**
 * Seconds between consecutive files by the camera clock. Cameras disagree on what `creation_time` marks (the
 * start of the recording, or when the file was closed), so take whichever reading makes the gaps smallest.
 */
export function clockGaps(ordered: PartFacts[]): (number | null)[] {
  if (ordered.some((p) => p.createdAtMs == null)) return ordered.map(() => null);
  const t = ordered.map((p) => p.createdAtMs! / 1000);
  const d = ordered.map((p) => p.durationSeconds);
  const asStart = ordered.map((_, k) => (k ? t[k]! - (t[k - 1]! + d[k - 1]!) : null));
  const asEnd = ordered.map((_, k) => (k ? t[k]! - d[k]! - t[k - 1]! : null));
  const size = (g: (number | null)[]) => g.reduce((s: number, v) => s + Math.abs(v ?? 0), 0);
  return size(asEnd) < size(asStart) ? asEnd : asStart;
}

// ---------------------------------------------------------------------------------------------------------
// The order

const CONFIDENCE_RANK: Record<OrderConfidence, number> = { low: 0, medium: 1, high: 2 };

export function orderParts(parts: PartFacts[], seams: SeamEvidence): OrderResult {
  const n = parts.length;
  if (n === 0) return { parts: [], confidence: "high", summary: "No files." };
  const sigs = signals(parts);
  const sig = (name: SignalName) => sigs.find((s) => s.name === name);
  const clock = sig("clock") ?? sig("timecode");

  // The order the signals give, strongest first; files they can't tell apart share a rank.
  const byKeys = parts.map((_, i) => i).sort((a, b) => {
    for (const s of sigs) {
      const c = compareKeys(s.keys[a]!, s.keys[b]!);
      if (c) return c;
    }
    return 0;
  });
  const rank = new Array<number>(n);
  byKeys.forEach((i, pos) => {
    const prev = byKeys[pos - 1];
    const tied = prev !== undefined && sigs.every((s) => compareKeys(s.keys[i]!, s.keys[prev]!) === 0);
    rank[i] = tied ? rank[prev]! : pos;
  });
  const cost = (i: number, j: number) => seamCost(seams, i, j);
  const bySignals = cheapestChain(n, cost, rank); // ties broken by the seams
  const bySeams = cheapestChain(n, cost);
  const seamsDecisive = n > 1 && bySeams.every((j, k) => k === 0 || decisiveLink(seams, bySeams[k - 1]!, j) !== null);
  const clockComplete = clock !== undefined && isComplete(clock);

  let order = bySignals;
  let summary: string;
  const same = (a: number[], b: number[]) => a.every((v, k) => v === b[k]);
  if (n === 1) {
    summary = "One file.";
  } else if (clockComplete) {
    summary = seamsDecisive && !same(bySeams, bySignals)
      ? "Ordered by the camera clock, but the picture and sound suggest a different order. Check it before joining."
      : `Ordered by the camera clock${seamsDecisive ? ", and every seam matches" : ""}.`;
  } else if (seamsDecisive) {
    order = bySeams;
    const kinds = new Set(bySeams.slice(1).map((j, k) => decisiveLink(seams, bySeams[k]!, j)!.kind));
    const what = kinds.size === 2 ? "picture and sound" : kinds.has("overlap") ? "sound" : "picture";
    const disagree = sigs.filter((s) => isComplete(s) && !same(orderBy(s, n), bySeams));
    summary = disagree.length
      ? `Ordered by where each file's ${what} continues from the last. The ${disagree.map(signalNoun).join(" and ")} disagree, so Studio went with the ${what}.`
      : `Ordered by where each file's ${what} continues from the last.`;
  } else if (sigs.length && sigs.some(isComplete)) {
    const top = sigs.find(isComplete)!;
    summary = `Ordered by ${signalNoun(top)}. The seams couldn't confirm every file, so check the order.`;
  } else {
    summary = "Studio couldn't find a reliable clue to the order. Check it, and drag files into place.";
  }

  const ordered = order.map((i) => parts[i]!);
  const gaps = clockGaps(ordered);
  const out: OrderedPart[] = order.map((i, k) => {
    const prev = k > 0 ? order[k - 1]! : null;
    const next = k + 1 < n ? order[k + 1]! : null;
    // A file's place rests on its link to the file before it (the first file: to the one after it).
    const [a, b] = prev !== null ? [prev, i] : next !== null ? [i, next] : [i, i];
    const judged = n === 1 ? { confidence: "high" as const, reason: "The only file." } : judgeLink(a, b, prev === null);
    const overlap = prev !== null ? (seams.overlap[prev]?.[i]?.seconds ?? 0) : 0;
    return {
      id: parts[i]!.id,
      name: parts[i]!.name,
      durationSeconds: parts[i]!.durationSeconds,
      confidence: judged.confidence,
      reason: judged.reason,
      overlapSeconds: round(overlap, 2),
      gapSeconds: gaps[k] == null ? null : round(gaps[k]!, 1),
    };
  });
  const confidence = out.reduce<OrderConfidence>((c, p) => (CONFIDENCE_RANK[p.confidence] < CONFIDENCE_RANK[c] ? p.confidence : c), "high");
  return { parts: out, confidence, summary };

  /** How sure we are that b follows a, in words for the pastor. `first`: phrase it for a (the first file). */
  function judgeLink(a: number, b: number, first: boolean): { confidence: OrderConfidence; reason: string } {
    const link = decisiveLink(seams, a, b);
    const other = first ? parts[b]!.name : parts[a]!.name;
    const against = sigs.filter((s) => isComplete(s) && says(s, a, b) < 0).map(signalNoun);
    const caveat = against.length ? ` The ${against.join(" and ")} disagree.` : "";
    if (link) {
      const why =
        link.kind === "overlap"
          ? first
            ? `Its last ${fmtSeconds(link.seconds)} repeat at the start of ${other}.`
            : `Its first ${fmtSeconds(link.seconds)} repeat the end of ${other}; the join trims them.`
          : first
            ? `Its last frame continues into ${other}.`
            : `Its first frame continues from the end of ${other}.`;
      return { confidence: "high", reason: why + caveat };
    }
    // A seam that decisively joins a or b to some other file contradicts this placement.
    const contradicted = parts.some((_, k) => k !== a && k !== b && (decisiveLink(seams, a, k) || decisiveLink(seams, k, b)));
    const support = sigs.find((s) => says(s, a, b) > 0);
    if (!support) return { confidence: "low", reason: `No clue puts it ${first ? "first" : `after ${other}`}. Check its place.` };
    const clue = signalReason(support, a, b, first, other);
    if (contradicted) return { confidence: "low", reason: `${clue} But the picture doesn't continue here. Check its place.` };
    if (support.name === "clock" || support.name === "timecode") return { confidence: against.length ? "medium" : "high", reason: clue + caveat };
    if (support.name === "numbering") return { confidence: against.length ? "low" : "medium", reason: clue + caveat };
    return { confidence: "low", reason: `${clue} File dates are the weakest clue.${caveat}` };
  }

  function signalReason(s: Signal, a: number, b: number, first: boolean, other: string): string {
    const subject = first ? a : b;
    switch (s.name) {
      case "clock":
        return first ? `The camera clock puts it before ${other}.` : `The camera clock puts it after ${other}.`;
      case "timecode":
        return first ? `Its timecode comes before ${other}'s.` : `Its timecode follows ${other}'s.`;
      case "numbering": {
        const label = cameraNumber(parts[subject]!.name)!.label;
        return first ? `Its file number (${label}) comes before ${other}'s.` : `Its file number (${label}) comes after ${other}'s.`;
      }
      case "modified":
        return first ? `Its file date is before ${other}'s.` : `Its file date is after ${other}'s.`;
    }
  }
}

function orderBy(s: Signal, n: number): number[] {
  return Array.from({ length: n }, (_, i) => i).sort((a, b) => compareKeys(s.keys[a]!, s.keys[b]!));
}

function signalNoun(s: Signal): string {
  return { clock: "camera clock", timecode: "timecodes", numbering: "file numbers", modified: "file dates" }[s.name];
}

const round = (v: number, places: number) => Math.round(v * 10 ** places) / 10 ** places;
const fmtSeconds = (s: number) => `${s.toFixed(1)} s`;
