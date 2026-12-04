import { aiUsage, type Db } from "@studio/db";
import type { AiFeature, AiUsageSummary, AiUsageTotals } from "@studio/shared";
import { eq, type SQL, sql } from "drizzle-orm";
import { json, UUID_RE } from "../http.ts";

const totals = {
  calls: sql<number>`count(*)::int`,
  failedCalls: sql<number>`count(*) filter (where not ${aiUsage.ok})::int`,
  inputTokens: sql<number>`coalesce(sum(${aiUsage.inputTokens}), 0)::float8`,
  outputTokens: sql<number>`coalesce(sum(${aiUsage.outputTokens}), 0)::float8`,
  cacheReadTokens: sql<number>`coalesce(sum(${aiUsage.cacheReadTokens}), 0)::float8`,
  cacheCreationTokens: sql<number>`coalesce(sum(${aiUsage.cacheCreationTokens}), 0)::float8`,
  costUsd: sql<number>`coalesce(sum(${aiUsage.costUsd}), 0)::float8`,
  durationMs: sql<number>`coalesce(sum(${aiUsage.durationMs}), 0)::float8`,
};

/** Totals over the calls `where` matches (all of them when omitted). */
export async function usageTotals(db: Db, where?: SQL): Promise<AiUsageTotals> {
  const [row] = await db.select(totals).from(aiUsage).where(where);
  return row!;
}

/** Totals per sermon (null: calls outside a sermon), most expensive first. */
export async function usageBySermon(db: Db): Promise<(AiUsageTotals & { sermonId: string | null })[]> {
  return db
    .select({ sermonId: aiUsage.sermonId, ...totals })
    .from(aiUsage)
    .groupBy(aiUsage.sermonId)
    .orderBy(sql`sum(${aiUsage.costUsd}) desc nulls last`);
}

export async function aiUsageSummary(db: Db, sermonId: string | null): Promise<AiUsageSummary> {
  const all = await usageTotals(db);
  if (!sermonId) return { sermon: null, all };
  const where = eq(aiUsage.sermonId, sermonId);
  const byFeature = (await db
    .select({ feature: aiUsage.feature, ...totals })
    .from(aiUsage)
    .where(where)
    .groupBy(aiUsage.feature)
    .orderBy(aiUsage.feature)) as (AiUsageTotals & { feature: AiFeature })[];
  return { sermon: { ...(await usageTotals(db, where)), byFeature }, all };
}

/** `GET /api/ai-usage?sermonId=…`: what AI cost for one sermon, and in total (API-equivalent estimate). */
export async function aiUsageRoute(db: Db, url: URL): Promise<Response> {
  const sermonId = url.searchParams.get("sermonId");
  return json(await aiUsageSummary(db, sermonId && UUID_RE.test(sermonId) ? sermonId : null));
}
