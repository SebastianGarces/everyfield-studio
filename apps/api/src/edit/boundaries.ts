import type { BoundaryMethod, TimelineRegion } from "@studio/shared";
import type { AudioAnalysis } from "./analysis.ts";
import type { TranscriptSegment } from "./transcriber.ts";

/**
 * Where the sermon starts and ends in a raw service recording.
 *
 * Audio pass: a sermon is the longest stretch of speech. Speech regions join into one block across pauses
 * and short music stings; a run of music longer than `musicBreakSeconds` (a worship song) or a silence longer
 * than `silenceBreakSeconds` ends the block. The block with the most speech wins, so worship songs and
 * announcements that a song separates from the sermon fall outside it.
 *
 * Transcript pass (when a local transcriber is available): snap both ends to whole sentences so the first and
 * last sentences are kept, and move the start past announcements spoken in the same block (see
 * `refineWithTranscript` for how a cue phrase inside the sermon is kept from cutting it).
 */

export interface Boundaries {
  startSeconds: number;
  endSeconds: number;
  method: BoundaryMethod;
  /** Things a person should check, shown in the step detail (e.g. two speech stretches were joined). */
  notes?: string[];
}

export interface DetectOptions {
  musicBreakSeconds?: number;
  silenceBreakSeconds?: number;
  /**
   * Music no longer than this between the sermon and another mostly-speech stretch is joined into the sermon
   * (a video illustration, a keys pad under prayer, a unison reading). Worship songs run minutes.
   */
  mergeGapSeconds?: number;
  /** Silence kept before the first word and after the last one. */
  leadSeconds?: number;
  tailSeconds?: number;
}

export function detectSermon(analysis: AudioAnalysis, opts: DetectOptions = {}): Boundaries {
  const musicBreak = opts.musicBreakSeconds ?? 8;
  const silenceBreak = opts.silenceBreakSeconds ?? 45;
  const mergeGap = opts.mergeGapSeconds ?? 60;
  const lead = opts.leadSeconds ?? 0.5;
  const tail = opts.tailSeconds ?? 0.75;
  const { timeline, durationSeconds } = analysis;
  const whole: Boundaries = { startSeconds: 0, endSeconds: durationSeconds, method: "whole-recording" };

  type Block = { first: number; last: number; speech: number };
  const blocks: Block[] = [];
  let cur: Block | null = null;
  for (let i = 0; i < timeline.length; i++) {
    const r = timeline[i]!;
    const len = r.endSeconds - r.startSeconds;
    if (r.kind === "speech") {
      if (cur) {
        cur.last = i;
        cur.speech += len;
      } else {
        cur = { first: i, last: i, speech: len };
        blocks.push(cur);
      }
    } else if (cur && ((r.kind === "music" && len > musicBreak) || (r.kind === "silence" && len > silenceBreak))) {
      cur = null;
    }
  }
  if (blocks.length === 0) return whole;
  const bestIndex = blocks.reduce((a, b, i) => (b.speech > blocks[a]!.speech ? i : a), 0);

  // Join neighbours across short music: a sermon is never split in two by a 20 s video illustration, and the
  // shorter half is never silently dropped. Only mostly-speech neighbours join, so a worship set never does.
  const span = (b: Block) => timeline[b.last]!.endSeconds - timeline[b.first]!.startSeconds;
  const gap = (a: Block, b: Block) => timeline[b.first]!.startSeconds - timeline[a.last]!.endSeconds;
  const mostlySpeech = (b: Block) => b.speech >= 0.6 * span(b);
  let lo = bestIndex;
  let hi = bestIndex;
  const joined: number[] = [];
  while (lo > 0 && gap(blocks[lo - 1]!, blocks[lo]!) <= mergeGap && mostlySpeech(blocks[lo - 1]!)) {
    joined.push(gap(blocks[lo - 1]!, blocks[lo]!));
    lo--;
  }
  while (hi < blocks.length - 1 && gap(blocks[hi]!, blocks[hi + 1]!) <= mergeGap && mostlySpeech(blocks[hi + 1]!)) {
    joined.push(gap(blocks[hi]!, blocks[hi + 1]!));
    hi++;
  }

  const first = timeline[blocks[lo]!.first]!;
  const last = timeline[blocks[hi]!.last]!;
  const before = timeline[blocks[lo]!.first - 1];
  const after = timeline[blocks[hi]!.last + 1];

  // Next to silence, keep a short lead-in/tail. Next to music, give a little extra so a word that overlaps the
  // label boundary is not clipped; the transcript pass tightens this when it can.
  const startSeconds = before?.kind === "music" ? first.startSeconds - lead : startOfSoundAfter(analysis, first.startSeconds) - lead;
  const endSeconds = after?.kind === "music" ? last.endSeconds + lead : endOfSoundBefore(analysis, last.endSeconds) + tail;
  return {
    startSeconds: clamp(round(startSeconds), 0, durationSeconds),
    endSeconds: clamp(round(endSeconds), 0, durationSeconds),
    method: "audio",
    notes: joined.length
      ? [`Joined ${joined.length + 1} speech stretches across ${joined.map((g) => `${Math.round(g)} s`).join(", ")} of music`]
      : [],
  };
}

/** The first moment after `t` that is not inside a silence. */
function startOfSoundAfter({ silences }: AudioAnalysis, t: number): number {
  const s = silences.find((x) => x.startSeconds <= t && x.endSeconds > t);
  return s ? s.endSeconds : t;
}

/** The last moment before `t` that is not inside a silence. */
function endOfSoundBefore({ silences }: AudioAnalysis, t: number): number {
  const s = silences.find((x) => x.startSeconds < t && x.endSeconds >= t);
  return s ? s.startSeconds : t;
}

// Cue words. Lower case, matched on word boundaries against each transcript segment.
const ANNOUNCEMENT_CUES = [
  "announcement", "announcements", "sign up", "signup", "register", "registration", "this week", "next sunday",
  "next week", "connect card", "small group", "small groups", "give online", "giving", "tithe", "offering",
  "kids ministry", "youth group", "potluck", "parking", "welcome to", "good morning everyone", "if you're new",
];
const SERMON_START_CUES = [
  "turn with me", "turn in your bible", "turn in your bibles", "open your bible", "open your bibles", "our text",
  "the text today", "the scripture", "our scripture", "we're in the book of", "if you have your bible",
  "let's read", "read with me", "this morning we", "today we're", "series", "be in the book of", "get to the word",
  "get into the word",
];
const AFTER_SERMON_CUES = [
  "before you go", "before you leave", "you're dismissed", "you are dismissed", "see you next week",
  "have a great week", "as the band comes", "as the team comes", "announcement", "announcements",
];

/** Refinement keeps at least this share of the audio's sermon block, or is ignored (a misread cue). */
const MIN_KEPT_SHARE = 0.5;

const hasCue = (text: string, cues: string[]) => {
  const t = ` ${text.toLowerCase().replace(/[^a-z' ]+/g, " ").replace(/\s+/g, " ")} `;
  return cues.some((c) => t.includes(` ${c} `));
};

export interface RefineOptions {
  /** How far into the sermon to look for announcements. */
  headSeconds?: number;
  /** Announcements are contiguous from the block start: this long without a cue ends them. */
  announcementGapSeconds?: number;
  /** Announcement cues in at least two sentences this close together before the start moves. */
  clusterSeconds?: number;
  /** Closing remarks are looked for only this close to the end, and only after a pause this long. */
  tailWindowSeconds?: number;
  tailPauseSeconds?: number;
  /** The most the transcript may move a boundary inward from the audio pass; a larger move is not made. */
  maxInwardSeconds?: number;
  /** The most a sentence snap may move a boundary outward. */
  maxSnapSeconds?: number;
  /** Silences from the audio pass, to confirm the pause before closing remarks. */
  silences?: { startSeconds: number; endSeconds: number }[];
}

/**
 * Cue phrases such as "this week" or "before you go" also occur inside sermons, so a single one never moves a
 * boundary: announcements must be a run of cues from the block start, and closing remarks must follow a real
 * pause in the last minute and a half. Every move inward is capped. When in doubt, keep more: a person can
 * nudge a boundary in seconds, but cut sermon minutes are gone from the master.
 */
export function refineWithTranscript(audio: Boundaries, segments: TranscriptSegment[], opts: RefineOptions = {}): Boundaries {
  const head = opts.headSeconds ?? 600;
  const announcementGap = opts.announcementGapSeconds ?? 60;
  const cluster = opts.clusterSeconds ?? 30;
  const tailWindow = opts.tailWindowSeconds ?? 90;
  const tailPause = opts.tailPauseSeconds ?? 2;
  const maxInward = opts.maxInwardSeconds ?? 180;
  const maxSnap = opts.maxSnapSeconds ?? 5;
  const segs = segments.filter((s) => s.text.trim() && s.endSeconds > s.startSeconds).sort((a, b) => a.startSeconds - b.startSeconds);
  const inside = segs.filter((s) => s.endSeconds > audio.startSeconds && s.startSeconds < audio.endSeconds);
  if (inside.length === 0) return audio;

  const notes = [...(audio.notes ?? [])];
  let start = audio.startSeconds;
  let end = audio.endSeconds;

  // Announcements in the same block as the sermon: a run of cues from the block start, ended by a minute with
  // no cue or by a sermon-start cue. The sermon starts at that cue, or after the last announcement.
  const headSegs = inside.filter((s) => s.startSeconds < audio.startSeconds + head);
  const cues: number[] = [];
  let lastCueEnd = audio.startSeconds;
  let sermonCue = -1;
  for (let i = 0; i < headSegs.length; i++) {
    const s = headSegs[i]!;
    if (hasCue(s.text, SERMON_START_CUES)) {
      sermonCue = i;
      break;
    }
    if (s.startSeconds - lastCueEnd > announcementGap) break;
    if (hasCue(s.text, ANNOUNCEMENT_CUES)) {
      cues.push(i);
      lastCueEnd = s.endSeconds;
    }
  }
  const clustered = cues.some((c, k) => k > 0 && headSegs[c]!.startSeconds - headSegs[cues[k - 1]!]!.startSeconds <= cluster);
  if (clustered) {
    const lastCue = cues.at(-1)!;
    const from = sermonCue >= 0 ? headSegs[sermonCue] : headSegs[lastCue + 1];
    if (from) {
      const proposed = from.startSeconds - 0.25;
      if (proposed - audio.startSeconds <= maxInward) start = proposed;
      else notes.push(`Announcements may run until ${fmt(proposed)}; kept the start at ${fmt(audio.startSeconds)}`);
    }
  }

  // Closing remarks after the sermon: a cue in the last minute and a half, after a real pause.
  const paused = (prev: TranscriptSegment, cue: TranscriptSegment) =>
    cue.startSeconds - prev.endSeconds >= tailPause ||
    (opts.silences ?? []).some(
      (x) => x.endSeconds - x.startSeconds >= tailPause && x.startSeconds >= prev.startSeconds && x.endSeconds <= cue.startSeconds + 1,
    );
  for (let i = 1; i < segs.length; i++) {
    const cue = segs[i]!;
    const prev = segs[i - 1]!;
    if (cue.startSeconds < audio.endSeconds - tailWindow || cue.startSeconds >= audio.endSeconds) continue;
    if (prev.endSeconds <= start + 60 || !hasCue(cue.text, AFTER_SERMON_CUES) || !paused(prev, cue)) continue;
    const proposed = prev.endSeconds + 0.4;
    if (audio.endSeconds - proposed <= maxInward) end = proposed;
    break;
  }

  // Whole sentences: never start or end inside a segment.
  const firstSeg = segs.find((s) => s.endSeconds > start);
  if (firstSeg && firstSeg.startSeconds < start && start - firstSeg.startSeconds <= maxSnap) start = firstSeg.startSeconds - 0.25;
  const lastSeg = [...segs].reverse().find((s) => s.startSeconds < end);
  if (lastSeg && lastSeg.endSeconds > end && lastSeg.endSeconds - end <= maxSnap) end = lastSeg.endSeconds + 0.4;

  // Never let words throw away most of the speech the audio found: that is a misread cue, not a sermon.
  if (end - start < (audio.endSeconds - audio.startSeconds) * MIN_KEPT_SHARE) {
    return { ...audio, notes: [...notes, "The transcript disagreed with the audio; kept the audio's times"] };
  }
  return { startSeconds: Math.max(0, round(start)), endSeconds: round(end), method: "audio+transcript", notes };
}

const fmt = (s: number) => {
  const t = Math.max(0, Math.round(s));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const sec = String(t % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
};

/** The timeline clipped for display, unchanged regions otherwise. */
export function regionsBetween(timeline: TimelineRegion[], a: number, b: number): TimelineRegion[] {
  return timeline.filter((r) => r.endSeconds > a && r.startSeconds < b);
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const round = (n: number) => Math.round(n * 1000) / 1000;

/**
 * Narrow the audio pass's speech block to the preacher's voice (see `voice.ts`). On a full service the block
 * holds the announcements, the offering, the introduction and the host's closing as well as the sermon. A span
 * that keeps less than a quarter of the block or under five minutes is not trusted: the block stays.
 */
export function narrowToVoice(audio: Boundaries, span: { startSeconds: number; endSeconds: number } | null): Boundaries {
  if (!span) return audio;
  const block = audio.endSeconds - audio.startSeconds;
  const kept = span.endSeconds - span.startSeconds;
  if (kept < 300 || kept < 0.25 * block) {
    return { ...audio, notes: [...(audio.notes ?? []), "The preacher's voice was not clear enough to narrow the sermon"] };
  }
  const startSeconds = Math.max(audio.startSeconds, span.startSeconds);
  const endSeconds = Math.min(audio.endSeconds, span.endSeconds);
  const moved = startSeconds - audio.startSeconds > 5 || audio.endSeconds - endSeconds > 5;
  return {
    ...audio,
    startSeconds: round(startSeconds),
    endSeconds: round(endSeconds),
    notes: moved ? [...(audio.notes ?? []), `Another voice speaks from ${fmt(audio.startSeconds)} to ${fmt(startSeconds)} and from ${fmt(endSeconds)} to ${fmt(audio.endSeconds)}`] : audio.notes,
  };
}

/** A sentence from word timings. */
export interface Sentence {
  startSeconds: number;
  endSeconds: number;
  text: string;
  words: number;
  /** Whisper's word starts are reliable; its word ends stretch toward the next word. */
  lastWordStartSeconds: number;
  /** Each word with its end capped like the sentence's, for cutting after a word inside it. */
  wordTimes: { text: string; startSeconds: number; endSeconds: number }[];
}

/** whisper wraps a sung line in a pair of ♪ marks; a lyric line is never longer than this. */
const MAX_LYRIC_SECONDS = 15;

/**
 * The words whisper heard sung: those between a ♪ and the next ♪ when that one follows within
 * `MAX_LYRIC_SECONDS`. A lone ♪ marks music without making the words after it lyrics.
 */
function lyricWords(sorted: TranscriptSegment[]): Set<TranscriptSegment> {
  const marks = sorted.flatMap((w, i) => (/♪/.test(w.text) ? [i] : []));
  const lyrics = new Set<TranscriptSegment>();
  for (let k = 0; k + 1 < marks.length; ) {
    const [a, b] = [marks[k]!, marks[k + 1]!];
    if (sorted[b]!.startSeconds - sorted[a]!.startSeconds > MAX_LYRIC_SECONDS) {
      k++;
      continue;
    }
    for (let i = a + 1; i < b; i++) lyrics.add(sorted[i]!);
    k += 2;
  }
  return lyrics;
}

/**
 * Whole sentences from one-word transcript segments: a sentence ends at . ? ! or at a pause of `pauseSeconds`
 * (whisper sometimes drops punctuation). Non-speech tokens such as "(audience applauding)" or ♪ are dropped, and
 * so are the lyrics whisper wraps in ♪ marks: a worship song after the sermon is not the sermon's last sentence.
 * A word's end is capped at `maxWordSeconds` after its start: whisper stretches the last word before a pause
 * up to the next word.
 */
export function sentencesFromWords(words: TranscriptSegment[], pauseSeconds = 0.8, maxWordSeconds = 1.2): Sentence[] {
  const out: Sentence[] = [];
  let cur: { start: number; end: number; lastStart: number; parts: string[]; times: Sentence["wordTimes"] } | null = null;
  let inAside = false;
  const close = () => {
    if (cur && cur.parts.length) out.push({ startSeconds: cur.start, endSeconds: cur.end, text: cur.parts.join(" "), words: cur.parts.length, lastWordStartSeconds: cur.lastStart, wordTimes: cur.times });
    cur = null;
  };
  const sorted = [...words].sort((a, b) => a.startSeconds - b.startSeconds);
  const lyrics = lyricWords(sorted);
  for (const w of sorted) {
    const t = w.text.trim();
    if (!t) continue;
    if (/^[[(]/.test(t)) inAside = true;
    if (inAside || lyrics.has(w) || /♪/.test(t) || /^[*-]+$/.test(t) || !/[a-z0-9]/i.test(t)) {
      if (/[\])]$/.test(t)) inAside = false;
      // Music ends a sentence: words on either side of it are not one sentence.
      if (/♪/.test(t)) close();
      continue;
    }
    const end = Math.min(w.endSeconds, w.startSeconds + maxWordSeconds);
    if (cur && w.startSeconds - cur.end >= pauseSeconds) close();
    if (!cur) cur = { start: w.startSeconds, end, lastStart: w.startSeconds, parts: [], times: [] };
    cur.lastStart = w.startSeconds;
    const word = t.replace(/^[-"“]+/, "");
    cur.parts.push(word);
    cur.times.push({ text: word, startSeconds: w.startSeconds, endSeconds: end });
    cur.end = Math.max(cur.end, end);
    if (/[.?!]["”]?$/.test(t)) close();
  }
  close();
  return out;
}

/** Courtesies before the sermon proper: greeting the room, thanking whoever introduced you, "be seated". */
const COURTESY =
  /\b(good (morning|afternoon|evening)|thank you|thanks|be seated|maybe seated|have a seat|take a seat|welcome|good to see you|great to see you|we see you|how are (you|we) doing|hello|you did (good|great|well)|amen|hallelujah|praise the lord|online family)\b/i;

export interface SnapOptions {
  /** Courtesy sentences are skipped only this far into the sermon. */
  courtesySeconds?: number;
  /** Silence kept before the first word and after the last one. */
  leadSeconds?: number;
  tailSeconds?: number;
  /** The most a snap may move a boundary outward, and inward (a greeting skipped, a sentence near its edge). */
  maxOutwardSeconds?: number;
  maxInwardSeconds?: number;
  /** How far past the voice's end the end may be carried to the preacher's last words before a song. */
  maxCarrySeconds?: number;
  /** A pause this long ends the preacher's run of words: nothing past it is carried. */
  carryPauseSeconds?: number;
  /**
   * Where the audio pass heard music (`AudioAnalysis.timeline`). A sentence mostly inside music was sung: whisper
   * writes a sung prayer or a worship song as plain words when it misses the ♪, so neither end lands on one.
   */
  music?: { startSeconds: number; endSeconds: number }[];
}

/** True when at least half of the sentence lies inside the music regions. */
function sungIn(music: { startSeconds: number; endSeconds: number }[]) {
  return (s: Sentence) => {
    const len = Math.max(s.endSeconds - s.startSeconds, 0.01);
    let inside = 0;
    for (const m of music) inside += Math.max(0, Math.min(m.endSeconds, s.endSeconds) - Math.max(m.startSeconds, s.startSeconds));
    return inside >= 0.5 * len;
  };
}

/**
 * Put both ends on whole sentences from a word-level transcript of the two edges. The start is the first
 * sentence the preacher's span reaches into, past any greeting or thanks ("Good morning, good morning", "Thank
 * you, be seated": the spec starts at the first sentence of the sermon itself). The end is after the last
 * sentence the span reaches into. Each boundary moves at most `maxOutwardSeconds` out and `maxInwardSeconds` in, so
 * an edge whose words are missing stays where the voice put it.
 */
export function snapToSentences(b: Boundaries, words: TranscriptSegment[], opts: SnapOptions = {}): Boundaries {
  const courtesyFor = opts.courtesySeconds ?? 45;
  const lead = opts.leadSeconds ?? 0.3;
  const tail = opts.tailSeconds ?? 0.5;
  const maxOut = opts.maxOutwardSeconds ?? 15;
  const maxIn = opts.maxInwardSeconds ?? 60;
  const sentences = sentencesFromWords(words);
  if (sentences.length === 0) return b;
  const notes = [...(b.notes ?? [])];
  let start = b.startSeconds;
  let end = b.endSeconds;

  const sung = sungIn(opts.music ?? []);
  let i = sentences.findIndex((s) => s.endSeconds > b.startSeconds + 0.5);
  if (i >= 0) {
    const skipped: string[] = [];
    let skippedSinging = false;
    for (; i + 1 < sentences.length; i++) {
      const s = sentences[i]!;
      // A greeting first: one said over the band's last chords is a greeting, not singing (seen on a real service).
      if (s.startSeconds < b.startSeconds + courtesyFor && s.words <= 12 && COURTESY.test(s.text)) skipped.push(s.text);
      else if (s.startSeconds < b.startSeconds + maxIn && sung(s)) skippedSinging = true;
      else break;
    }
    const proposed = sentenceStart(sentences, i, lead);
    if (b.startSeconds - proposed <= maxOut && proposed - b.startSeconds <= maxIn) {
      start = proposed;
      if (skippedSinging) notes.push("Starts after the singing");
      if (skipped.length) notes.push(`Starts after the greeting ("${skipped.join(" ").slice(0, 80)}")`);
    }
  }

  const reached = sentences.findLastIndex((s) => s.startSeconds < b.endSeconds - 0.5);
  const lastIndex = sentences.findLastIndex((s, k) => k <= reached && !sung(s));
  if (lastIndex >= 0) {
    const last = sentences[lastIndex]!;
    const after = sentences[lastIndex + 1];
    const proposed = Math.min(last.endSeconds + tail, after ? after.startSeconds - 0.1 : Infinity);
    if (proposed - b.endSeconds <= maxOut && b.endSeconds - proposed <= maxIn) {
      end = proposed;
      if (lastIndex < reached) notes.push("Ends before the singing");
    }
    const carried = carryToSong(sentences, lastIndex, musicMarks(words), opts.carryPauseSeconds ?? 3, tail, sung);
    if (carried && carried.endSeconds > end && carried.endSeconds - b.endSeconds <= (opts.maxCarrySeconds ?? 30)) {
      end = carried.endSeconds;
      notes.push(`Ends at the preacher's last words before the song ("…${carried.lastWords}"), with the band already playing under him`);
    }
  }
  if (!(end - start > 60)) return b;
  return { ...b, startSeconds: round(start), endSeconds: round(end), notes };
}

/**
 * Where an edit that opens on `sentences[i]` starts: `lead` before its first word, but never inside the sentence
 * before. That sentence's last word end is not trusted: a stretched "seated." ended where the next word began and
 * clipped 0.2 s of it on a real service, so the floor is half a second after that word starts.
 */
export function sentenceStart(sentences: Sentence[], i: number, lead = 0.3): number {
  const s = sentences[i]!;
  const before = sentences[i - 1];
  const floor = before ? Math.min(before.endSeconds, before.lastWordStartSeconds + 0.5) : -Infinity;
  // Over applause whisper squeezes the first words into no time at all ("All right, grab" all at 2055.46 on a real
  // service), so where they start is a guess. Open just after the sentence before instead (up to 8 s back), so no
  // word is clipped.
  const first = s.wordTimes[0];
  if (first && first.endSeconds - first.startSeconds < 0.05 && Number.isFinite(floor) && s.startSeconds - floor <= 8) return round(floor);
  return round(Math.max(s.startSeconds - lead, floor));
}

/** Where whisper heard music: a ♪, or an aside such as "[music]" or "(upbeat music)". */
function musicMarks(words: TranscriptSegment[]): number[] {
  const marks: number[] = [];
  let aside: number | null = null;
  for (const w of [...words].sort((a, b) => a.startSeconds - b.startSeconds)) {
    const t = w.text.trim();
    if (/^[[(]/.test(t)) aside = w.startSeconds;
    if (/♪/.test(t) || (aside !== null && /music|singing/i.test(t))) marks.push(aside ?? w.startSeconds);
    if (/[\])]$/.test(t)) aside = null;
  }
  return marks;
}

/** Praise words a preacher calls out as the band comes in; a phrase made only of these is not the sermon. */
const EXCLAMATION_WORDS = new Set(["hallelujah", "halleluiah", "alleluia", "amen", "hosanna", "glory", "praise", "the", "thank", "thanks", "you", "lord", "god", "jesus", "yes", "oh", "wow"]);
const isExclamation = (phrase: string[]) => phrase.every((w) => EXCLAMATION_WORDS.has(w.toLowerCase().replace(/[^a-z]/g, "")));

/**
 * The end of an altar call the band plays under (issue #7). The pad colours the preacher's voice, so the voice
 * print lets go of him several sentences before he stops, and no audio signal tried tells him from the song that
 * follows. His words do: he keeps talking without a real pause, then hands over to the band with a run of
 * "hallelujah"s, and whisper hears music. Carry the end through his sentences and end after his last words,
 * before the "hallelujah"s.
 *
 * Carried only when the run of words reaches that handover (two praise calls in a row, or music): a long pause,
 * a closing cue, or the end of what was transcribed leaves the end where it was, because keeping any of the song
 * is worse than losing a few seconds of altar call. A single "Hallelujah." between sentences does not end it.
 */
function carryToSong(
  sentences: Sentence[],
  lastIndex: number,
  marks: number[],
  maxPause: number,
  tail: number,
  sung: (s: Sentence) => boolean,
): { endSeconds: number; lastWords: string } | null {
  // The words after the last sentence the voice reached, in phrases split at punctuation and at sentence ends.
  type Phrase = { words: Sentence["wordTimes"]; sentence: Sentence };
  const phrases: Phrase[] = [];
  for (const sentence of sentences.slice(lastIndex + 1)) {
    let words: Sentence["wordTimes"] = [];
    for (const w of sentence.wordTimes) {
      words.push(w);
      if (/[,.?!;:]["”]?$/.test(w.text)) {
        phrases.push({ words, sentence });
        words = [];
      }
    }
    if (words.length) phrases.push({ words, sentence });
  }
  const before = sentences[lastIndex]!;
  let prevEnd = before.endSeconds;
  let prevStart = before.lastWordStartSeconds;
  let kept: Phrase["words"][number] | null = null;
  let praise = 0;
  const handedOver = (() => {
    for (const p of phrases) {
      const start = p.words[0]!.startSeconds;
      const mark = marks.find((m) => m >= prevStart && m <= start);
      if (mark !== undefined) return mark - prevEnd < maxPause;
      // Singing the audio heard as music is the song itself: never carried into, a handover when it follows at once.
      if (sung(p.sentence)) return start - prevEnd < maxPause;
      if (start - prevEnd >= maxPause || hasCue(p.sentence.text, AFTER_SERMON_CUES)) return false;
      if (isExclamation(p.words.map((w) => w.text))) {
        if (++praise >= 2) return true;
      } else {
        praise = 0;
        kept = p.words.at(-1)!;
      }
      prevEnd = p.words.at(-1)!.endSeconds;
      prevStart = p.words.at(-1)!.startSeconds;
    }
    // Out of words: carried only if music follows straight after them.
    const mark = marks.find((m) => m >= prevStart);
    return mark !== undefined && mark - prevEnd < maxPause;
  })();
  const last = kept as Phrase["words"][number] | null; // assigned inside the walk, which TypeScript can't follow
  if (!handedOver || !last) return null;
  const all = phrases.flatMap((p) => p.words);
  const at = all.indexOf(last);
  const nextStart = all[at + 1]?.startSeconds ?? marks.find((m) => m > last.startSeconds) ?? Infinity;
  return {
    endSeconds: round(Math.min(last.endSeconds + tail, nextStart - 0.1)),
    lastWords: all.slice(Math.max(0, at - 3), at + 1).map((w) => w.text).join(" "),
  };
}
