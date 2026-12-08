import type { ClipSummary, SermonDetail } from "@studio/shared";

/**
 * Which clip tools are open. Captions and Trim stay open on a clip whose render failed: saving a change in either renders it
 * again, and that is the only way to retry one (as on the old clip card). They close while it renders, for a
 * clip from an earlier edit (read-only), and when the sermon has no edited master to preview from.
 */
export function clipTools(clip: Pick<ClipSummary, "status" | "editRevision">, sermon: Pick<SermonDetail, "editRevision" | "masterUrl">) {
  const readOnly = clip.editRevision !== sermon.editRevision;
  const rendering = clip.status === "pending" || clip.status === "rendering";
  return { readOnly, rendering, canEdit: !readOnly && !rendering && Boolean(sermon.masterUrl) };
}

/**
 * Whether the clips rail offers Redo clips: the current edit has clips, nothing is making clips, the last attempt didn't
 * fail (its Try again comes first), the edit is ready and speech-to-text is set up.
 */
export function redoAvailable(s: Pick<SermonDetail, "status" | "editRevision"> & { publishing: { clips: Pick<SermonDetail["publishing"]["clips"], "clips" | "job" | "transcriber"> } }) {
  const c = s.publishing.clips;
  const busy = c.job?.status === "queued" || c.job?.status === "running";
  return s.status === "ready" && Boolean(c.transcriber) && !busy && c.job?.status !== "failed" && c.clips.some((x) => x.editRevision === s.editRevision);
}
