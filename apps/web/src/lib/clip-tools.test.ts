import { describe, expect, test } from "bun:test";
import { clipTools, redoAvailable } from "./clip-tools";

describe("clip tools", () => {
  const sermon = { editRevision: 2, masterUrl: "/media/master-r2.mp4" };

  test("a clip whose render failed can still be edited: saving captions or a trim is how it renders again", () => {
    expect(clipTools({ status: "failed", editRevision: 2 }, sermon).canEdit).toBe(true);
  });

  test("closed while rendering, for a clip from an earlier edit, and without a master", () => {
    expect(clipTools({ status: "ready", editRevision: 2 }, sermon).canEdit).toBe(true);
    expect(clipTools({ status: "rendering", editRevision: 2 }, sermon).canEdit).toBe(false);
    expect(clipTools({ status: "pending", editRevision: 2 }, sermon).canEdit).toBe(false);
    expect(clipTools({ status: "ready", editRevision: 1 }, sermon)).toMatchObject({ readOnly: true, canEdit: false });
    expect(clipTools({ status: "ready", editRevision: 2 }, { editRevision: 2, masterUrl: null }).canEdit).toBe(false);
  });
});

describe("Redo clips button", () => {
  const job = (status: "queued" | "running" | "succeeded" | "failed") => ({ status }) as never;
  const sermon = (over: { status?: "ready" | "processing"; job?: never; revisions?: number[]; transcriber?: string | null } = {}) => ({
    status: over.status ?? "ready",
    editRevision: 2,
    publishing: { clips: { transcriber: over.transcriber === undefined ? "whisper" : over.transcriber, job: over.job ?? job("succeeded"), clips: (over.revisions ?? [2]).map((editRevision) => ({ editRevision })) as never } },
  });

  test("AC:REDO-1 shown once the current edit has clips and nothing is making them", () => {
    expect(redoAvailable(sermon())).toBe(true);
  });

  test("hidden with no clips for this edit, while clips are being made, after a failure (Try again shows), and mid-edit", () => {
    expect(redoAvailable(sermon({ revisions: [] }))).toBe(false);
    expect(redoAvailable(sermon({ revisions: [1] }))).toBe(false);
    expect(redoAvailable(sermon({ job: job("running") }))).toBe(false);
    expect(redoAvailable(sermon({ job: job("queued") }))).toBe(false);
    expect(redoAvailable(sermon({ job: job("failed") }))).toBe(false);
    expect(redoAvailable(sermon({ status: "processing" }))).toBe(false);
    expect(redoAvailable(sermon({ transcriber: null }))).toBe(false);
  });
});
