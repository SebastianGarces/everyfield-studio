import type { Word } from "@studio/shared";

/**
 * Caption corrections: speech-to-text sometimes writes a word that sounds like the one said ("naval gazing" for
 * "navel gazing"). The publishing-copy call, which already reads the whole transcript and each clip's words, may
 * name such words; code accepts a correction only when it swaps one word for one word that sounds the same or
 * is spelled nearly the same. Anything that rewords, adds or drops words is refused. Accepted corrections change
 * the cached words before captions are built; each changed word keeps whisper's original in `heard`.
 */

export interface Correction {
  heard: string;
  meant: string;
}

export const MAX_CORRECTIONS_PER_CLIP = 5;

const WORD = /^[A-Za-z]+(?:['’][A-Za-z]+)?$/;

/** The word without surrounding punctuation, lower-cased, with a curly apostrophe made straight. */
export const bare = (s: string) => s.trim().replace(/^[^A-Za-z']+|[^A-Za-z']+$/g, "").replace(/’/g, "'").toLowerCase();

/** American Soundex: words that sound alike share a code (naval and navel are both N140). */
export function soundex(word: string): string {
  const w = word.toLowerCase().replace(/[^a-z]/g, "");
  if (!w) return "";
  const code = (c: string) => ("bfpv".includes(c) ? "1" : "cgjkqsxz".includes(c) ? "2" : "dt".includes(c) ? "3" : c === "l" ? "4" : "mn".includes(c) ? "5" : c === "r" ? "6" : "");
  let out = w[0]!.toUpperCase();
  let last = code(w[0]!);
  for (const c of w.slice(1)) {
    const d = code(c);
    if (d && d !== last) out += d;
    // h and w don't separate two equal codes; vowels do.
    if (c !== "h" && c !== "w") last = d;
  }
  return out.padEnd(4, "0").slice(0, 4);
}

export function levenshtein(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = row[j]!;
      row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return row[b.length]!;
}

/**
 * Accept a correction for one clip, or say why not. Both sides are single words; `heard` is a word of the clip;
 * the two sound alike (same Soundex code) and differ by at most two letters. So "naval" → "navel" and "there" →
 * "their" pass; "not" → "now" (a different sound), "sin" → "sinful" (more than two letters) and anything with a
 * space fail.
 */
export function checkCorrection(c: Correction, clipText: string): { ok: true; correction: Correction } | { ok: false; reason: string } {
  const edges = (s: string) => s.trim().replace(/’/g, "'").replace(/^[^A-Za-z']+|[^A-Za-z']+$/g, "");
  const heard = edges(c.heard);
  const meant = edges(c.meant);
  if (!WORD.test(heard) || !WORD.test(meant)) return { ok: false, reason: `"${c.heard}" → "${c.meant}": one word for one word only` };
  const h = bare(heard);
  const m = bare(meant);
  if (h === m) return { ok: false, reason: `"${c.heard}" → "${c.meant}": no change` };
  if (!clipText.split(/\s+/).some((w) => bare(w) === h)) return { ok: false, reason: `"${c.heard}" is not a word of this clip` };
  if (soundex(h) !== soundex(m)) return { ok: false, reason: `"${c.heard}" → "${c.meant}": they don't sound alike` };
  if (levenshtein(h, m) > 2) return { ok: false, reason: `"${c.heard}" → "${c.meant}": more than a two-letter change` };
  return { ok: true, correction: { heard: h, meant } };
}

/** The accepted corrections for one clip (at most five, one per heard word) and the refusals, for the log. */
export function acceptCorrections(list: Correction[], clipText: string): { accepted: Correction[]; refused: string[] } {
  const accepted: Correction[] = [];
  const refused: string[] = [];
  for (const c of list) {
    const r = checkCorrection(c, clipText);
    if (!r.ok) refused.push(r.reason);
    else if (accepted.some((a) => a.heard === r.correction.heard)) refused.push(`"${c.heard}" corrected twice`);
    else if (accepted.length >= MAX_CORRECTIONS_PER_CLIP) refused.push(`more than ${MAX_CORRECTIONS_PER_CLIP} corrections`);
    else accepted.push(r.correction);
  }
  return { accepted, refused };
}

/** One word with a correction applied: surrounding punctuation and a leading capital stay. */
function fix(text: string, meant: string): string {
  const m = /^([^A-Za-z']*)(.*?)([^A-Za-z']*)$/.exec(text.trim())!;
  const core = m[2]!;
  const cased = core === core.toUpperCase() && core.length > 1 ? meant.toUpperCase() : /^[A-Z]/.test(core) ? meant[0]!.toUpperCase() + meant.slice(1) : meant.toLowerCase();
  return `${m[1]}${cased}${m[3]}`;
}

/**
 * Apply corrections to the words that start inside a window. Returns new words (the input is not changed) and
 * how many changed; a changed word keeps whisper's text in `heard` (the first one, if corrected again).
 */
export function applyCorrections(words: Word[], window: { startSeconds: number; endSeconds: number }, corrections: Correction[]): { words: Word[]; changed: number } {
  if (!corrections.length) return { words, changed: 0 };
  const byHeard = new Map(corrections.map((c) => [bare(c.heard), c.meant]));
  let changed = 0;
  const out = words.map((w) => {
    if (w.startSeconds < window.startSeconds - 0.5 || w.startSeconds >= window.endSeconds) return w;
    const meant = byHeard.get(bare(w.text));
    if (!meant) return w;
    changed++;
    return { ...w, text: fix(w.text, meant), heard: w.heard ?? w.text };
  });
  return { words: out, changed };
}
