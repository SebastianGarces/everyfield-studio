import { aiUsage, type Db, type NewAiUsage } from "@studio/db";
import { AiError, type AiBackend, type AiModel, NO_USAGE, oneLine } from "./model.ts";

/** Where usage rows go: the `ai_usage` table, or a list in tests and scripts that run without a database. */
export type UsageSink = (row: NewAiUsage) => Promise<void>;

/** Writes each call's row to `ai_usage`. A failed write is logged, never the reason a feature fails. */
export function dbUsageSink(db: Db): UsageSink {
  return async (row) => {
    try {
      await db.insert(aiUsage).values(row);
    } catch (err) {
      console.error("ai_usage: could not record a call", { feature: row.feature, error: err instanceof Error ? err.message : String(err) });
    }
  };
}

/**
 * The one wrapper every language-model call goes through: features get an `AiModel` only from here. Each call is
 * timed and recorded (feature, sermon, model, tokens, the provider's cost figure, duration, success or failure)
 * before its answer or error goes back to the feature. A worker shutdown (aborted signal) is recorded as a failure
 * too: the tokens may already have been spent.
 */
export function metered(backend: AiBackend, sink: UsageSink, scope: { sermonId: string | null }): AiModel {
  return {
    name: backend.name,
    async generate({ feature, ...input }, opts) {
      const t0 = performance.now();
      const record = (ok: boolean, usage: typeof NO_USAGE, error: string | null) =>
        sink({ feature, sermonId: scope.sermonId, backend: backend.name, ...usage, model: usage.model ?? backend.model ?? null, durationMs: Math.round(performance.now() - t0), ok, error });
      try {
        const { output, usage } = await backend.complete(input, opts);
        await record(true, usage, null);
        return output;
      } catch (err) {
        const usage = err instanceof AiError ? err.usage : NO_USAGE;
        await record(false, usage, oneLine(err instanceof Error ? err.message : String(err), 300));
        throw err;
      }
    },
  };
}
