/**
 * Compare the AI judge's clip picks with the rule picker's on one transcript.
 *
 *   bun apps/api/scripts/clip-judge-eval.ts <words.json> [--within=START,END] [--model=haiku] [--markdown=out.md]
 *
 * `words.json` is the word-timed transcript `make_clips` caches per edit revision
 * (`<MEDIA_DIR>/churches/<church>/sermons/<sermon>/work/words-r<N>.json`), or a bare array of words.
 * Runs the local Claude Code CLI (your subscription, never the paid API), the same judge the worker uses with
 * `STUDIO_CLIP_JUDGE=claude`, and prints both sets of picks with their first lines, titles and reasons.
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { chooseClips, type ClipPick, claudeCliJudge, rulePicks } from "../src/clips/judge.ts";
import type { Word } from "../src/clips/pick.ts";

const args = process.argv.slice(2);
const flag = (name: string) => args.find((a) => a.startsWith(`--${name}=`))?.split("=").slice(1).join("=");
const file = args.find((a) => !a.startsWith("--"));
if (!file) {
  console.error("usage: bun apps/api/scripts/clip-judge-eval.ts <words.json> [--within=START,END] [--model=haiku] [--markdown=out.md]");
  process.exit(2);
}
const json = (await Bun.file(file).json()) as { words?: Word[] } | Word[];
const words = Array.isArray(json) ? json : (json.words ?? []);
const [lo, hi] = (flag("within") ?? "").split(",").map(Number);
const range = { withinStartSeconds: Number.isFinite(lo) ? lo : undefined, withinEndSeconds: Number.isFinite(hi) && hi! > 0 ? hi : undefined };
const model = flag("model") ?? "haiku";
const bin = process.env.STUDIO_CLAUDE_BIN || Bun.which("claude") || join(homedir(), ".local", "bin", "claude");

console.log(`${words.length} words, ${fmt(words[0]?.startSeconds ?? 0)}–${fmt(words.at(-1)?.endSeconds ?? 0)}`);
const rules = rulePicks(words, range);
const t0 = performance.now();
const judged = await chooseClips(words, claudeCliJudge({ bin, model }), { ...range, onError: (e) => console.error("judge error:", e) });
const seconds = ((performance.now() - t0) / 1000).toFixed(1);

console.log(`\nJudge: ${judged.by === "judge" ? `${judged.note}` : judged.note} · ${judged.attempts} call(s) · ${seconds} s`);
for (const [i, p] of judged.problems.entries()) console.log(`  problems with answer ${i + 1}:\n    ${p.join("\n    ")}`);
print("AI judge picks", judged.by === "judge" ? judged.picks : []);
print("Rule picks", rules);

const md = flag("markdown");
if (md) {
  const row = (who: string, p: ClipPick, i: number) =>
    `| ${who} ${i + 1} | ${fmt(p.startSeconds)}–${fmt(p.endSeconds)} (${Math.round(p.endSeconds - p.startSeconds)} s) | ${cell(p.title)} | ${cell(firstLine(p))} | ${p.judgment ? `${p.judgment.total}/25` : `rules ${p.score.toFixed(2)}`} | ${cell(p.why ?? "")} |`;
  const lines = [
    "| Pick | Where | Title | Opens with | Score | Reason |",
    "|---|---|---|---|---|---|",
    ...(judged.by === "judge" ? judged.picks.map((p, i) => row("Judge", p, i)) : []),
    ...rules.map((p, i) => row("Rules", p, i)),
  ];
  await Bun.write(md, `${lines.join("\n")}\n`);
  console.log(`\nMarkdown table written to ${md}`);
}

function print(heading: string, picks: ClipPick[]) {
  console.log(`\n── ${heading} (${picks.length}) ──`);
  for (const [i, p] of picks.entries()) {
    const s = p.judgment ? `${p.judgment.total}/25 ${Object.entries(p.judgment.scores).map(([k, v]) => `${k} ${v}`).join(", ")}` : `rule score ${p.score.toFixed(2)}`;
    console.log(`${i + 1}. ${fmt(p.startSeconds)}–${fmt(p.endSeconds)} (${Math.round(p.endSeconds - p.startSeconds)} s)  “${p.title}”  [${s}]`);
    console.log(`   opens: ${firstLine(p)}`);
    if (p.why) console.log(`   why:   ${p.why}`);
  }
}

function firstLine(p: ClipPick) {
  const t = p.openingLine.trim();
  return t.length > 110 ? `${t.slice(0, 109)}…` : t;
}
function cell(s: string) {
  return s.replace(/\|/g, "\\|");
}
function fmt(s: number) {
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
}
