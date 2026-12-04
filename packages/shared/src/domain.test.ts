import { describe, expect, test } from "bun:test";
import { canTransitionJob, CreateSermonInput, TERMINAL_JOB_STATUSES } from "./index.ts";

describe("job state machine", () => {
  test("terminal states other than failed cannot move", () => {
    expect(canTransitionJob("succeeded", "queued")).toBe(false);
    expect(canTransitionJob("cancelled", "running")).toBe(false);
  });
  test("a failed job can be re-queued, a queued job cannot skip to succeeded", () => {
    expect(canTransitionJob("failed", "queued")).toBe(true);
    expect(canTransitionJob("queued", "succeeded")).toBe(false);
  });
  test("terminal statuses are exactly succeeded, failed, cancelled", () => {
    expect([...TERMINAL_JOB_STATUSES].sort()).toEqual(["cancelled", "failed", "succeeded"]);
  });
});

describe("create sermon input", () => {
  test("trims the title and refuses a blank one", () => {
    const id = "6f1c2c1e-1d0a-4c43-9a7e-5c7f2c0b9a11";
    expect(CreateSermonInput.safeParse({ churchId: id, title: "   ", rawUploadId: id }).success).toBe(false);
    expect(CreateSermonInput.parse({ churchId: id, title: "  Grace  ", rawUploadId: id }).title).toBe("Grace");
  });
});
