import { HealthResponse, SermonListResponse } from "@studio/shared";

/** Server-only access to the Bun API. The browser never needs to know API_URL. */
const apiUrl = () => (process.env.API_URL ?? "http://localhost:3001").replace(/\/$/, "");

export interface StudioOverview {
  apiUrl: string;
  health: HealthResponse | null;
  sermons: SermonListResponse["sermons"];
  error: string | null;
}

export async function fetchOverview(): Promise<StudioOverview> {
  const base = apiUrl();
  try {
    const healthRes = await fetch(`${base}/health`, { signal: AbortSignal.timeout(3000) });
    const health = HealthResponse.parse(await healthRes.json());
    if (!health.db.ok) return { apiUrl: base, health, sermons: [], error: null };
    const sermonsRes = await fetch(`${base}/api/sermons`, { signal: AbortSignal.timeout(3000) });
    if (!sermonsRes.ok) throw new Error(`GET /api/sermons → ${sermonsRes.status}`);
    const { sermons } = SermonListResponse.parse(await sermonsRes.json());
    return { apiUrl: base, health, sermons, error: null };
  } catch (err) {
    return { apiUrl: base, health: null, sermons: [], error: err instanceof Error ? err.message : String(err) };
  }
}
