import { describe, expect, test } from "bun:test";
import { padAfter, padBefore, type Word } from "@studio/shared";
import { alignWordsToAudio } from "./align.ts";

/** 10 ms frame levels: speech at -15 dB, quiet at -60 dB, between the given [start, end) seconds of speech. */
function levels(seconds: number, speech: [number, number][], dips: [number, number][] = []): Float32Array {
  const db = new Float32Array(Math.round(seconds * 100)).fill(-60);
  for (const [a, b] of speech) db.fill(-15, Math.round(a * 100), Math.round(b * 100));
  for (const [a, b] of dips) db.fill(-28, Math.round(a * 100), Math.round(b * 100));
  return db;
}
const w = (text: string, startSeconds: number, endSeconds: number): Word => ({ text, startSeconds, endSeconds });

// Nov 29, 1235: whisper gave "him." 1234.85–1235.60 and "So" from 1235.60, but the audio is quiet from 1235.00
// and "So" is spoken from 1235.50. Here shifted to 5 s: "him." spoken 4.85–5.00, "So" from 5.50.
describe("word boundaries move onto the audio's pauses", () => {
  test("touching whisper words get the real pause between them, so a clip end gets its full pad", () => {
    const words = [w("for", 4.5, 4.85), w("him.", 4.85, 5.6), w("So", 5.6, 5.82)];
    const db = levels(8, [[4.5, 5.0], [5.5, 5.82]]);
    const [, him, so] = alignWordsToAudio(words, db);
    expect(him!.endSeconds).toBeCloseTo(5.0, 2);
    expect(so!.startSeconds).toBeCloseTo(5.5, 2);
    // Before: the gap was 0, so no pad, and the cut at 5.6 already held 0.1 s of "So". Now: 0.4 s, in the quiet.
    expect(padAfter(words[1]!.endSeconds, words[2]!.startSeconds)).toBe(5.6);
    expect(padAfter(him!.endSeconds, so!.startSeconds)).toBe(5.4);
  });

  test("fluent speech has no pause: the words meet at the quietest frame near whisper's boundary", () => {
    // "proclaimed. And": no quiet stretch, a short dip 40 ms after whisper's boundary.
    const words = [w("proclaimed.", 7.71, 8.72), w("And", 8.72, 8.98)];
    const db = levels(10, [[7.6, 9.0]], [[8.76, 8.78]]);
    const [a, b] = alignWordsToAudio(words, db);
    expect(a!.endSeconds).toBeCloseTo(8.76, 2);
    expect(b!.startSeconds).toBeCloseTo(8.76, 2);
    expect(padAfter(a!.endSeconds, b!.startSeconds)).toBeCloseTo(8.76, 2); // no room: no pad
  });

  test("a short dip inside speech (a stop consonant) is not a pause, and a silence that never ends in speech is not one either", () => {
    const words = [w("Grace", 1.0, 1.5), w("abounds.", 1.5, 2.2)];
    // A 50 ms dip: no gap is made; the words just meet in the dip.
    const [grace, abounds] = alignWordsToAudio(words, levels(4, [[1.0, 1.45], [1.5, 2.2]]));
    expect(abounds!.startSeconds).toBe(grace!.endSeconds);
    expect(abounds!.startSeconds).toBeCloseTo(1.45, 2);
    // Speech stops at 1.2 and never resumes inside the window: whisper's start stays.
    const tail = [w("Amen.", 1.0, 1.2), w("[end]", 1.2, 3.5)];
    expect(alignWordsToAudio(tail, levels(5, [[1.0, 1.2]]))[1]!.startSeconds).toBe(1.2);
  });

  test("a clip start after a real pause gets the full pad, and never reaches the word before", () => {
    const words = [w("rival.", 4.0, 4.84), w("But", 4.84, 5.01)];
    const db = levels(7, [[4.0, 4.24], [4.76, 5.01]]);
    const [rival, but] = alignWordsToAudio(words, db);
    const start = padBefore(but!.startSeconds, rival!.endSeconds);
    expect(start).toBeCloseTo(4.36, 2);
    expect(start).toBeGreaterThan(rival!.endSeconds + 0.05 - 1e-9);
  });
});
