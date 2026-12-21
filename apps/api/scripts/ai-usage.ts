/**
 * What AI has cost, per sermon and in total, from the `ai_usage` table (one row per language-model call).
 *
 *   bun apps/api/scripts/ai-usage.ts [--sermon=<id>] [--json]
 *
 * Cost is what the Claude CLI reported per call (`total_cost_usd`): the API list-price equivalent. The local CLI
 * runs on a subscription that is not billed per call, so this estimates what the same calls would cost on the API.
 */
import { createDb, sermons } from "@studio/db";
import { inArray } from "drizzle-orm";
import { aiUsageSummary, usageBySermon } from "../src/routes/ai-usage.ts";

const args = process.argv.slice(2);
const sermonId = args.find((a) => a.startsWith("--sermon="))?.slice("--sermon=".length) ?? null;
if (!args.includes("--json")) console.log("Dollar totals include Claude API estimates only. Codex reports tokens only.");
const { db, close } = createDb(undefined, { max: 1 });
try {
  if (sermonId) {
    const summary = await aiUsageSummary(db, sermonId);
    if (args.includes("--json")) console.log(JSON.stringify(summary, null, 2));
    else {
      const s = summary.sermon!;
      console.log(`Sermon ${sermonId}: ${s.calls} call(s), ${s.failedCalls} failed, ${usd(s.costUsd)}`);
      for (const f of s.byFeature) console.log(`  ${f.feature.padEnd(16)} ${String(f.calls).padStart(3)} call(s)  ${tokens(f)}  ${usd(f.costUsd)}`);
      console.log(`All sermons: ${usd(summary.all.costUsd)} over ${summary.all.calls} call(s)`);
    }
  } else {
    const rows = await usageBySermon(db);
    const ids = rows.map((r) => r.sermonId).filter((id): id is string => id !== null);
    const titles = new Map(
      ids.length ? (await db.select({ id: sermons.id, title: sermons.title }).from(sermons).where(inArray(sermons.id, ids))).map((s) => [s.id, s.title]) : [],
    );
    const total = rows.reduce((n, r) => n + r.costUsd, 0);
    if (args.includes("--json")) console.log(JSON.stringify({ sermons: rows.map((r) => ({ ...r, title: r.sermonId ? (titles.get(r.sermonId) ?? null) : null })), totalCostUsd: total }, null, 2));
    else {
      console.log("AI usage per sermon (API-equivalent estimate; the CLI subscription is not billed per call)\n");
      for (const r of rows) {
        const name = r.sermonId ? `${titles.get(r.sermonId) ?? "(deleted sermon)"} ${r.sermonId}` : "(no sermon: scripts)";
        console.log(`${usd(r.costUsd).padStart(10)}  ${String(r.calls).padStart(3)} call(s)  ${tokens(r)}  ${name}`);
      }
      console.log(`${"".padStart(10, "─")}\n${usd(total).padStart(10)}  total over ${rows.reduce((n, r) => n + r.calls, 0)} call(s)`);
    }
  }
} finally {
  await close();
}

function usd(n: number) {
  return `$${n.toFixed(4)}`;
}
function tokens(t: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheCreationTokens: number }) {
  return `in ${t.inputTokens} · out ${t.outputTokens} · cache read ${t.cacheReadTokens} · cache write ${t.cacheCreationTokens}`;
}
