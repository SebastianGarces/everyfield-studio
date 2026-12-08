import type { ClipSummary } from "./api.ts";

/**
 * Why Redo clips leaves a clip alone: it is on YouTube (or on its way there), scheduled to go public there, or the
 * pastor changed it by hand. Anything else is replaced.
 */
export type ClipKeep = "posted" | "posting" | "scheduled" | "edited";

/** The one rule for what Redo clips keeps, used by the confirm, the rail and the job. */
export function clipKeep(clip: Pick<ClipSummary, "youtube" | "youtubeJob" | "youtubeUploading" | "handEdited">, now = Date.now()): ClipKeep | null {
  if (clip.youtube) return clip.youtube.publishAt && Date.parse(clip.youtube.publishAt) > now ? "scheduled" : "posted";
  // An upload session that never finished may still have made the video: keep the clip so Try again can find it.
  if (clip.youtubeUploading) return "posting";
  if (clip.youtubeJob && (clip.youtubeJob.status === "queued" || clip.youtubeJob.status === "running")) return "posting";
  return clip.handEdited ? "edited" : null;
}

/** The clips of the current edit that Redo clips would replace, and those it would keep. */
export function redoPlan<C extends Pick<ClipSummary, "youtube" | "youtubeJob" | "youtubeUploading" | "handEdited" | "editRevision">>(clips: C[], editRevision: number, now = Date.now()) {
  const current = clips.filter((c) => c.editRevision === editRevision);
  return { replace: current.filter((c) => clipKeep(c, now) == null), keep: current.filter((c) => clipKeep(c, now) != null) };
}

const n = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;

/** The confirm's sentence: "Replace 7 clips. Keep 3 posted or edited clips." */
export function redoConfirmLine(replace: number, keep: number): string {
  const kept = keep ? ` Keep ${n(keep, "posted or edited clip")}.` : "";
  return replace ? `Replace ${n(replace, "clip")}.${kept}` : `Nothing to replace.${kept} New clips are added beside them.`;
}

/** The label a kept clip carries in the list. */
export const KEEP_LABELS: Record<ClipKeep, string> = { posted: "Posted", posting: "Posting", scheduled: "Scheduled", edited: "Kept (edited)" };
