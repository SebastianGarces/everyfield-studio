import { describe, expect, test } from "bun:test";
import type { ClipSummary } from "./api.ts";
import { clipKeep, redoConfirmLine, redoPlan } from "./redo-clips.ts";

const NOW = Date.parse("2026-12-08T12:00:00Z");
type Clip = Pick<ClipSummary, "youtube" | "youtubeJob" | "youtubeUploading" | "handEdited" | "editRevision">;
const clip = (over: { youtube?: { publishAt: string | null }; job?: "queued" | "running" | "failed" | "succeeded"; uploading?: boolean; handEdited?: boolean; editRevision?: number } = {}): Clip =>
  ({
    youtube: over.youtube ? { id: "v", url: "", title: "", visibility: "private", channel: null, ...over.youtube } : null,
    youtubeJob: over.job ? ({ status: over.job } as never) : null,
    youtubeUploading: over.uploading ?? false,
    handEdited: over.handEdited ?? false,
    editRevision: over.editRevision ?? 1,
  }) as Clip;

describe("what Redo clips keeps", () => {
  test("AC:REDO-5 posted, posting and scheduled clips are kept", () => {
    expect(clipKeep(clip({ youtube: { publishAt: null } }), NOW)).toBe("posted");
    expect(clipKeep(clip({ youtube: { publishAt: "2026-12-07T12:00:00Z" } }), NOW)).toBe("posted"); // already went public
    expect(clipKeep(clip({ youtube: { publishAt: "2026-12-09T12:00:00Z" } }), NOW)).toBe("scheduled");
    expect(clipKeep(clip({ job: "running" }), NOW)).toBe("posting");
    expect(clipKeep(clip({ job: "queued" }), NOW)).toBe("posting");
  });

  test("AC:REDO-5 an interrupted upload (session started, job failed) is kept: the video may exist on YouTube", () => {
    expect(clipKeep(clip({ uploading: true, job: "failed" }), NOW)).toBe("posting");
  });

  test("AC:REDO-6 hand-edited clips are kept; untouched ones and failed posts are replaced", () => {
    expect(clipKeep(clip({ handEdited: true }), NOW)).toBe("edited");
    expect(clipKeep(clip(), NOW)).toBeNull();
    expect(clipKeep(clip({ job: "failed" }), NOW)).toBeNull();
  });

  test("AC:REDO-2 the plan counts only the current edit's clips, and the confirm says it plainly", () => {
    const clips = [clip(), clip(), clip({ handEdited: true }), clip({ youtube: { publishAt: null } }), clip({ editRevision: 0 })];
    const plan = redoPlan(clips, 1, NOW);
    expect([plan.replace.length, plan.keep.length]).toEqual([2, 2]);
    expect(redoConfirmLine(7, 3)).toBe("Replace 7 clips. Keep 3 posted or edited clips.");
    expect(redoConfirmLine(1, 1)).toBe("Replace 1 clip. Keep 1 posted or edited clip.");
    expect(redoConfirmLine(5, 0)).toBe("Replace 5 clips.");
    expect(redoConfirmLine(0, 2)).toBe("Nothing to replace. Keep 2 posted or edited clips. New clips are added beside them.");
  });
});
