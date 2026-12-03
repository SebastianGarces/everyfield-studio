import type { HealthResponse } from "@studio/shared";

export type DbPing = () => Promise<void>;

/** 200 when Postgres answers, 503 otherwise, so load balancers and the demo shell see a real signal. */
export async function health(ping: DbPing, version: string, timeoutMs = 2000): Promise<Response> {
  const started = performance.now();
  let db: HealthResponse["db"];
  try {
    await Promise.race([
      ping(),
      new Promise((_, reject) => setTimeout(() => reject(new Error(`db ping timed out after ${timeoutMs}ms`)), timeoutMs)),
    ]);
    db = { ok: true, latencyMs: Math.round((performance.now() - started) * 10) / 10 };
  } catch (err) {
    // Drizzle wraps driver errors ("Failed query: ..."); report the underlying cause, e.g. ECONNREFUSED.
    const cause = err instanceof Error && err.cause instanceof Error ? err.cause : err;
    db = { ok: false, latencyMs: null, error: cause instanceof Error ? cause.message || cause.name : String(cause) };
  }
  const body: HealthResponse = { status: db.ok ? "ok" : "degraded", db, version, time: new Date().toISOString() };
  return Response.json(body, { status: db.ok ? 200 : 503 });
}
