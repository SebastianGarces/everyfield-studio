// Run the edit job's sermon detection (`findSermon`) on a 16 kHz mono WAV, outside the job, and score it
// against hand-marked times. For proving detection on real services in minutes instead of a full render.
//
//   bun apps/api/scripts/detect-offline.ts <audio16k.wav> [trueStartSeconds trueEndSeconds]
//
// Uses whisper.cpp when STUDIO_WHISPER_MODEL points at a ggml model, as the job does.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeLevels, readWavLevels } from "../src/edit/analysis.ts";
import { detectSermon } from "../src/edit/boundaries.ts";
import { findSermon } from "../src/edit/find-sermon.ts";
import { localTranscriber } from "../src/edit/transcriber.ts";

const [wav, trueStart, trueEnd] = process.argv.slice(2);
if (!wav) throw new Error("usage: detect-offline.ts <audio16k.wav> [trueStartSeconds trueEndSeconds]");
const fmt = (s: number) => `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}:${(s % 60).toFixed(1).padStart(4, "0")}`;
const t0 = performance.now();
const analysis = analyzeLevels(await readWavLevels(wav));
const audio = detectSermon(analysis);
const workDir = await mkdtemp(join(tmpdir(), "studio-detect-"));
try {
  const found = await findSermon({ analysis, wavPath: wav, workDir, transcriber: await localTranscriber(), progress: async (d) => console.error(`… ${d}`) });
  const b = found.boundaries;
  console.log(`audio block   ${fmt(audio.startSeconds)} → ${fmt(audio.endSeconds)}`);
  console.log(`sermon        ${fmt(b.startSeconds)} → ${fmt(b.endSeconds)}  (${b.method}, ${found.transcript})`);
  for (const n of b.notes ?? []) console.log(`  note: ${n}`);
  if (trueStart && trueEnd) {
    const ds = b.startSeconds - Number(trueStart);
    const de = b.endSeconds - Number(trueEnd);
    console.log(`truth         ${fmt(Number(trueStart))} → ${fmt(Number(trueEnd))}`);
    console.log(`error         start ${ds >= 0 ? "+" : ""}${ds.toFixed(1)} s (+ = cut late), end ${de >= 0 ? "+" : ""}${de.toFixed(1)} s (+ = runs long)`);
  }
  console.log(`took ${((performance.now() - t0) / 1000).toFixed(1)} s`);
} finally {
  await rm(workDir, { recursive: true, force: true });
}
