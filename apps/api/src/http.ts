import type { ZodType } from "zod";

export function json(body: unknown, init: ResponseInit = {}): Response {
  return Response.json(body, init);
}

export function error(status: number, message: string, details?: unknown): Response {
  return Response.json(details === undefined ? { error: message } : { error: message, details }, { status });
}

export async function readJson<T>(req: Request, schema: ZodType<T>): Promise<{ ok: true; data: T } | { ok: false; response: Response }> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return { ok: false, response: error(400, "body must be JSON") };
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return { ok: false, response: error(422, "invalid input", parsed.error.issues) };
  return { ok: true, data: parsed.data };
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
