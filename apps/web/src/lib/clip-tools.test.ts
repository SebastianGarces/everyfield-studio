import { describe, expect, test } from "bun:test";
import { clipTools } from "./clip-tools";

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
