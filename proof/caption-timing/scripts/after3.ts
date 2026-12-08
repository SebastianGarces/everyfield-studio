// Caption timing on the Dec 6 "Take God Seriously" clips: the Dec 8 method (after2.ts), run on this branch's code
// (CODE=branch) or main's (CODE=main) on identical inputs. Read-only on the live media; scratch output only.
// Reference: whisper DTW word starts on each reel, -80 ms. Scorer: unchanged from after2.ts (LCS of normalised
// caption tokens to reference tokens; offset = shown time - reference start).
// Harness fix vs after2.ts: the pastor's caption text edits are carried over word by word (an equal-length
// replacement in the token sequence), not line by line: the line-by-line copy pasted old line text onto lines the
// new timings had grouped differently (e4825448's "WE KNOW WHO IS" was drawn on "WHO IS ACTUALLY LEADING").
import { captionLines, type Word } from "../../../packages/shared/src/index.ts";
import { captionStates } from "../../../apps/api/src/clips/captions.ts";
import { whisperCpp } from "../../../apps/api/src/edit/transcriber.ts";
import { localAligner, type Aligner } from "../../../apps/api/src/clips/aligner.ts";
import { dtwWords } from "./dtw-lib.ts";
import { onsets } from "./truth.ts";
const CODE = process.env.CODE ?? "branch";
const { retimeClips } = CODE === "main" ? await import("./main/retime.ts") : await import("../../../apps/api/src/clips/retime.ts");
const installed = await localAligner();
if (!installed) throw new Error("aligner not installed");
// The same installed Python and model; only the script differs (main's align.py or this branch's).
const script = process.env.ALIGN_SCRIPT ?? (CODE === "main" ? `${import.meta.dir}/main/align.py` : `${import.meta.dir}/../../../apps/api/aligner/align.py`);
const home = `${process.env.HOME}/.cache/everyfield-studio/aligner`;
const aligner: Aligner = {
  name: `wav2vec2 (${CODE})`,
  async align(wav, words) {
    const p = Bun.spawn([`${home}/venv/bin/python`, script], { stdin: new TextEncoder().encode(JSON.stringify({ wav, words })), stdout: "pipe", stderr: "pipe", env: { PATH: process.env.PATH ?? "", HF_HOME: `${home}/hf`, HF_HUB_OFFLINE: "1", TRANSFORMERS_VERBOSITY: "error" } });
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    if (code !== 0) throw new Error(`aligner exited ${code}: ${err.slice(-400)}`);
    return JSON.parse(out).words;
  },
};
const [clipsPath, dir, sermonDir, masterDir] = process.argv.slice(2);
const TAG = process.env.TAG ?? CODE;
const transcriber = whisperCpp("/opt/homebrew/bin/whisper-cli", `${process.env.HOME}/models/whisper/ggml-base.en.bin`);
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const q = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1)))] ?? NaN; };
const ms = (x: number) => Math.round(1000 * x);
function lcs(A: string[], B: string[]) {
  const dp = Array.from({ length: A.length + 1 }, () => new Int32Array(B.length + 1));
  for (let i = A.length - 1; i >= 0; i--) for (let j = B.length - 1; j >= 0; j--) dp[i]![j] = A[i] === B[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const out: [number, number][] = []; for (let i = 0, j = 0; i < A.length && j < B.length; ) { if (A[i] === B[j]) out.push([i++, j++]); else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) i++; else j++; }
  return out;
}
type Shown = { t: string; at: number; line: string };
function tokensAfter(lines: any[]): Shown[] {
  return lines.flatMap((l) => {
    const st = captionStates([l]); const words = l.text.split(" ");
    return words.map((t: string, k: number) => ({ t: norm(t), at: (st.find((s) => s.shown === k + 1) ?? st[0]!).startSeconds, line: l.text }));
  }).filter((x: Shown) => x.t);
}
function stats(shown: Shown[], ref: { text: string; startSeconds: number }[], on: number[]) {
  const pairs = lcs(shown.map((s) => s.t), ref.map((r) => norm(r.text)));
  const per = pairs.map(([i, j]) => ({ word: shown[i]!.t, line: shown[i]!.line, shownAt: +shown[i]!.at.toFixed(3), refAt: +(ref[j]!.startSeconds - 0.08).toFixed(3), offMs: ms(shown[i]!.at - (ref[j]!.startSeconds - 0.08)) }));
  const abs = per.map((o) => Math.abs(o.offMs) / 1000);
  const onErr = on.flatMap((o) => {
    let best = -1, bd = 0.4; pairs.forEach(([i, j], k) => { const d = Math.abs(ref[j]!.startSeconds - 0.08 - o); if (d < bd) [best, bd] = [k, d]; });
    return best < 0 ? [] : [shown[pairs[best]![0]]!.at - o];
  });
  return {
    words: pairs.length, signedMedianMs: ms(q(per.map((o) => o.offMs / 1000), 0.5)), absMedianMs: ms(q(abs, 0.5)), absP90Ms: ms(q(abs, 0.9)), absMaxMs: ms(Math.max(...abs)),
    within200Pct: +((100 * abs.filter((a) => a <= 0.2).length) / abs.length).toFixed(1), over400: per.filter((o) => Math.abs(o.offMs) > 400),
    onsets: onErr.length, onsetAbsMedianMs: ms(q(onErr.map(Math.abs), 0.5)), onsetWithin200: onErr.filter((e) => Math.abs(e) <= 0.2).length,
    perWord: per,
  };
}
/** The stored captions' text edits, carried onto `after` word by word where a token was replaced one for one. */
function keepEdits(after: any[], stored: any[]) {
  const A = after.flatMap((l, li) => l.text.split(" ").map((w: string, k: number) => ({ li, k, w })));
  const B = stored.flatMap((l) => l.text.split(" "));
  const a = A.map((x) => norm(x.w)), b = B.map(norm);
  // Equal-length runs between LCS anchors are one-for-one replacements.
  const pairs = lcs(a, b); const anchors: [number, number][] = [[-1, -1], ...pairs, [a.length, b.length]];
  const lines = after.map((l) => ({ ...l, toks: l.text.split(" ") }));
  for (let n = 0; n + 1 < anchors.length; n++) {
    const [i0, j0] = anchors[n]!, [i1, j1] = anchors[n + 1]!;
    if (i1 - i0 === j1 - j0) for (let d = 1; d < i1 - i0; d++) { const x = A[i0 + d]!; lines[x.li]!.toks[x.k] = B[j0 + d]!; }
  }
  return lines.map(({ toks, ...l }) => ({ ...l, text: toks.join(" ") }));
}
const out: any[] = [];
for (const c of (await Bun.file(clipsPath!).json()) as any[]) {
  const t = c.id.slice(0, 8); const dur = c.end - c.start;
  const ref = dtwWords(await Bun.file(`${dir}/${t}-dtw.json`).json());
  const on = await onsets(`${dir}/${t}.wav`);
  const all = (await Bun.file(`${sermonDir}/work/words-r${c.rev}.json`).json()).words as Word[];
  let after: any[]; let method = "cached";
  const cached = `${dir}/${t}-${TAG}-lines.json`;
  if (await Bun.file(cached).exists()) after = await Bun.file(cached).json();
  else {
    const onError = (e: unknown, m: string) => console.error(t, m, String(e));
    if (c.rev === 3) {
      const r = await retimeClips(all, [{ startSeconds: c.start, endSeconds: c.end }], { master: `${masterDir}/master-r3.mp4`, masterSeconds: 3600 * 3, aligner, transcriber, workDir: dir!, bounds: { lo: 0, hi: 1e9 }, onError });
      method = r.methods[0]!;
      after = captionLines(r.words, c.start, c.end);
    } else {
      // The rev-2 master was replaced by rev 3; the reel carries exactly its audio (0 ms lag), so it stands in, in
      // clip time. Only words that can be in the reel.
      const rel = all.map((w) => ({ ...w, startSeconds: w.startSeconds - c.start, endSeconds: w.endSeconds - c.start })).filter((w) => w.startSeconds >= -0.05 && w.startSeconds < dur);
      const r = await retimeClips(rel, [{ startSeconds: 0, endSeconds: dur }], { master: `${masterDir}/${c.key.split("/sermons/")[1]!.split("/").slice(1).join("/")}`, masterSeconds: dur, aligner, transcriber, workDir: dir!, bounds: { lo: 0, hi: 1e9 }, onError });
      method = r.methods[0]!;
      after = captionLines(r.words, 0, dur);
    }
    after = keepEdits(after, c.captions);
    await Bun.write(cached, JSON.stringify(after));
  }
  out.push({ id: t, rev: c.rev, title: c.title, seconds: +dur.toFixed(1), code: CODE, method, ...stats(tokensAfter(after), ref, on) });
}
console.log(JSON.stringify(out, null, 1));
