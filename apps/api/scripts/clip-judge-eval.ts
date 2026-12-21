/**
 * Compare the AI judge's clip picks with the rule picker's on one transcript, then show the AI copy: the YouTube
 * title and description, and each clip's title and social caption for the clips it would make.
 *
 *   bun apps/api/scripts/clip-judge-eval.ts <words.json> [--within=START,END] [--model=gpt-6.3-astra] [--effort=medium] [--markdown=out.md]
 *     [--church="Grace Church"] [--title="Sermon title"] [--preacher="Name"] [--date=2026-11-29] [--no-copy]
 *
 * `words.json` is the word-timed transcript `make_clips` caches per edit revision
 * (`<MEDIA_DIR>/churches/<church>/sermons/<sermon>/work/words-r<N>.json`), or a bare array of words.
 * Runs the configured CLI (your subscription, never the paid API), the same model the worker uses by
 * default, and prints both sets of picks with their first lines, titles and reasons. Every call is recorded in
 * `ai_usage` like the worker's (`--sermon=<id>` files them under that sermon); the script ends with their cost.
 */
import type { NewAiUsage } from "@studio/db";
import { writeClipCopy, writeYouTubeCopy } from "../src/ai/copy.ts";
import { dbUsageSink, metered } from "../src/ai/metered.ts";
import { localAiBackend } from "../src/ai/model.ts";
import { chooseClips, type ClipPick, clipJudge, rulePicks } from "../src/clips/judge.ts";
import { toSentences, usableWords, type Word } from "../src/clips/pick.ts";
import { runAiScript } from "./run-ai-script.ts";

const args = process.argv.slice(2);
const flag = (name: string) => args.find((a) => a.startsWith(`--${name}=`))?.split("=").slice(1).join("=");
const file = args.find((a) => !a.startsWith("--"));
if (!file) {
  console.error("usage: bun apps/api/scripts/clip-judge-eval.ts <words.json> [--within=START,END] [--model=gpt-6.3-astra] [--effort=medium] [--markdown=out.md]");
  process.exit(2);
}
const json = (await Bun.file(file).json()) as { words?: Word[] } | Word[];
const words = Array.isArray(json) ? json : (json.words ?? []);
const [lo, hi] = (flag("within") ?? "").split(",").map(Number);
const range = { withinStartSeconds: Number.isFinite(lo) ? lo : undefined, withinEndSeconds: Number.isFinite(hi) && hi! > 0 ? hi : undefined };
const backend = await localAiBackend({
  ...process.env,
  STUDIO_AI_MODEL: flag("model") ?? process.env.STUDIO_AI_MODEL,
  STUDIO_AI_EFFORT: flag("effort") ?? process.env.STUDIO_AI_EFFORT,
});
if (!backend) throw new Error("AI is off or the selected AI CLI is missing");

console.log(`${words.length} words, ${fmt(words[0]?.startSeconds ?? 0)}–${fmt(words.at(-1)?.endSeconds ?? 0)}`);
const rules = rulePicks(words, range);
const t0 = performance.now();
await runAiScript(async (db, signal) => {
  const calls: NewAiUsage[] = [];
  const toDb = dbUsageSink(db);
  const record = async (row: NewAiUsage) => {
    calls.push(row);
    await toDb(row);
  };
  const ai = metered(backend, record, { sermonId: flag("sermon") ?? null });
  const judged = await chooseClips(words, clipJudge(ai), { ...range, signal, onError: (e) => console.error("judge error:", e) });
  signal.throwIfAborted();
  const seconds = ((performance.now() - t0) / 1000).toFixed(1);

  console.log(`\nJudge: ${judged.by === "judge" ? `${judged.note}` : judged.note} · ${judged.attempts} call(s) · ${seconds} s`);
  for (const [i, p] of judged.problems.entries()) console.log(`  problems with answer ${i + 1}:\n    ${p.join("\n    ")}`);
  print("AI judge picks", judged.by === "judge" ? judged.picks : []);
  print("Rule picks", rules);

  let copyMd = "";
  if (!args.includes("--no-copy")) {
    const picks = judged.picks;
    const c0 = performance.now();
    const sentences = toSentences(usableWords(words, range));
    const sermon = { title: flag("title") ?? "Sermon", preacher: flag("preacher") ?? null, preachedOn: flag("date") ?? null, churchName: flag("church") ?? "Our Church" };
    const onError = (e: unknown) => console.error("copy error:", e);
    // Both calls must finish their cleanup and usage writes before the database closes.
    const [youtubeResult, clipResult] = await Promise.allSettled([
      writeYouTubeCopy({ sentences, sermon }, ai, { signal, onError }),
      writeClipCopy(
        { sentences, sermon, clips: picks.map((p, i) => ({ id: `clip${i + 1}`, startSeconds: p.startSeconds, endSeconds: p.endSeconds, text: p.words.map((w) => w.text).join(" ") })) },
        ai,
        { signal, onError },
      ),
    ]);
    signal.throwIfAborted();
    if (youtubeResult.status === "rejected") throw youtubeResult.reason;
    if (clipResult.status === "rejected") throw clipResult.reason;
    const yt = youtubeResult.value;
    const copy = clipResult.value;
    console.log(`\n── AI copy: YouTube ${yt.note} · clips ${copy.note} · ${yt.attempts + copy.attempts} call(s) · ${((performance.now() - c0) / 1000).toFixed(1)} s ──`);
    for (const [i, p] of [...yt.problems, ...copy.problems].entries()) console.log(`  problems with answer ${i + 1}:\n    ${p.join("\n    ")}`);
    if (yt.copy) {
      const youtube = yt.copy;
      console.log(`\nYouTube title (${youtube.title.length} chars): ${youtube.title}\n\nYouTube description:\n${youtube.description}`);
      copyMd += `**YouTube title** (${youtube.title.length} chars): ${youtube.title}\n\n**YouTube description**\n\n\`\`\`text\n${youtube.description}\n\`\`\`\n\n`;
    }
    if (copy.copy) {
      const { clips } = copy.copy;
      copyMd += `| Clip | Title | Social caption |\n|---|---|---|\n`;
      for (const [i, p] of picks.entries()) {
        const c = clips.get(`clip${i + 1}`)!;
        console.log(`\nClip ${i + 1} (${fmt(p.startSeconds)}): ${c.title}\n${c.socialCaption}`);
        copyMd += `| ${i + 1} (${fmt(p.startSeconds)}) | ${cell(c.title)} | ${cell(c.socialCaption.replace(/\n+/g, " "))} |\n`;
      }
    }
  }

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
    await Bun.write(md, `${lines.join("\n")}\n${copyMd ? `\n${copyMd}` : ""}`);
    console.log(`\nMarkdown table written to ${md}`);
  }

  const spent = calls.reduce((n, c) => n + (c.costUsd ?? 0), 0);
  console.log(`\nAI usage: ${calls.length} call(s), ${calls.some(c => c.costUsd != null) ? spent.toFixed(4) + " USD API-equivalent" : "cost unavailable"}`);
});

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
