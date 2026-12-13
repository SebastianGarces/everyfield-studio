import { describe, expect, test } from "bun:test";
import type { JoinResult, PartsOrder } from "@studio/shared";
import { joinRecording } from "./recording";

describe("a recording in several files", () => {
  test("AC:MULTI-JOIN-004 files picked out of order are joined in the detected order, with nothing asked in between", async () => {
    // Picked as part 3, part 1, part 2; Studio detects part 1, part 2, part 3.
    const picked = [
      { uploadId: "u3", name: "C0003.MP4", lastModifiedMs: 3 },
      { uploadId: "u1", name: "C0001.MP4", lastModifiedMs: 1 },
      { uploadId: "u2", name: "C0002.MP4", lastModifiedMs: 2 },
    ];
    const part = (uploadId: string, name: string) => ({ uploadId, name, durationSeconds: 600, confidence: "high" as const, reason: "", overlapSeconds: 0, gapSeconds: null });
    const detected: PartsOrder = { confidence: "low", summary: "", parts: [part("u1", "C0001.MP4"), part("u2", "C0002.MP4"), part("u3", "C0003.MP4")] };
    const calls: string[] = [];
    const joined: JoinResult = { uploadId: "joined", bytes: 1, durationSeconds: 1800, hasAudio: true, video: { width: 1920, height: 1080 }, method: "copy", trimmedSeconds: 0 };

    const result = await joinRecording(picked, "join-1", {
      order: async (parts) => {
        calls.push(`order ${parts.map((p) => p.uploadId).join(",")}`);
        return detected;
      },
      onOrdered: () => calls.push("ordered"),
      join: async (joinId, uploadIds) => {
        calls.push(`join ${joinId} ${uploadIds.join(",")}`);
        return joined;
      },
    });

    // Even a low-confidence order is joined as detected: no step waits for a person.
    expect(calls).toEqual(["order u3,u1,u2", "ordered", "join join-1 u1,u2,u3"]);
    expect(result).toBe(joined);
  });
});
