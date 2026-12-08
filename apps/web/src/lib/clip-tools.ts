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
 * Whether the clips rail offers Redo clips: the current edit has clips, nothing is making clips, the edit is ready and
 * speech-to-text is set up. After a failed redo it stays, beside the failure's Try again: some failures repeat on every
 * try (a removed clip, no new moment), and Redo clips asks afresh. After a failed first Make clips there are no clips.
 */
export function redoAvailable(s: Pick<SermonDetail, "status" | "editRevision"> & { publishing: { clips: Pick<SermonDetail["publishing"]["clips"], "clips" | "job" | "transcriber" | "redo"> } }) {
  const c = s.publishing.clips;
  const busy = c.job?.status === "queued" || c.job?.status === "running";
  const failedFirst = c.job?.status === "failed" && !c.redo;
  return s.status === "ready" && Boolean(c.transcriber) && !busy && !failedFirst && c.clips.some((x) => x.editRevision === s.editRevision);
}

/**
 * Whether the clips rail offers Download share pack: at least one clip of the current edit has finished rendering.
 * Clips still rendering wait for the next download; the pack's guide says how many were left out.
 */
export function sharePackAvailable(s: Pick<SermonDetail, "editRevision"> & { publishing: { clips: { clips: readonly Pick<ClipSummary, "editRevision" | "status" | "url">[] } } }) {
  return s.publishing.clips.clips.some((c) => c.editRevision === s.editRevision && c.status === "ready" && c.url != null);
}
