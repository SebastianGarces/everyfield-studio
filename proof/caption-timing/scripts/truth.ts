// Ground truth from the audio: speech onsets after a clear pause (>= 150 ms of quiet, then >= 120 ms of speech).
import { readWavLevels } from "../../../apps/api/src/edit/analysis.ts";
export async function onsets(wav: string): Promise<number[]> {
  const db = (await readWavLevels(wav)).db;
  const out: number[] = [];
  const pct = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(p * (s.length - 1))]!; };
  for (let i = 15; i < db.length - 12; i++) {
    const ctx = Array.from(db.subarray(Math.max(0, i - 150), Math.min(db.length, i + 150)));
    const floor = pct(ctx, 0.1), speech = pct(ctx, 0.9);
    if (speech - floor < 15) continue;
    const quiet = floor + (speech - floor) / 3;
    let ok = db[i]! >= quiet && db[i - 1]! < quiet;
    for (let k = 1; ok && k <= 15; k++) if (db[i - k]! >= quiet) ok = false;
    let loud = 0; for (let k = 0; k < 12; k++) if (db[i + k]! >= quiet) loud++;
    if (ok && loud >= 10) out.push(i * 0.01);
  }
  return out;
}
/** For each onset, error of the nearest word start (within 0.6 s) from a timing method. */
export function score(on: number[], starts: number[]) {
  return on.flatMap((o) => { let b = Infinity; for (const s of starts) if (Math.abs(s - o) < Math.abs(b)) b = s - o; return Math.abs(b) <= 0.6 ? [b] : []; });
}
