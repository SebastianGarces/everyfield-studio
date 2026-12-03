import { describe, expect, test } from "bun:test";
import { HealthResponse } from "@studio/shared";
import { health } from "./health.ts";

describe("/health", () => {
  test("returns 200 and db.ok when the database answers", async () => {
    const res = await health(async () => {}, "test");
    expect(res.status).toBe(200);
    const body = HealthResponse.parse(await res.json());
    expect(body.status).toBe("ok");
    expect(body.db.ok).toBe(true);
  });

  test("returns 503 with the reason when the database is down", async () => {
    const res = await health(async () => {
      throw new Error("connect ECONNREFUSED");
    }, "test");
    expect(res.status).toBe(503);
    const body = HealthResponse.parse(await res.json());
    expect(body.db).toMatchObject({ ok: false, error: "connect ECONNREFUSED" });
  });

  test("returns 503 when the ping hangs past the timeout", async () => {
    const res = await health(() => new Promise(() => {}), "test", 20);
    expect(res.status).toBe(503);
  });
});
