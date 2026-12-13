import type { SermonDetail } from "@studio/shared";

/**
 * Where the sermon's last words are in the edited video: before the closing clip and, when the edit ends on a
 * benediction, before it too. "Compare end" cues the edit here, the moment that matches the original's sermon end.
 */
export function editSermonEnd(s: Pick<SermonDetail, "durationSeconds" | "report">): number {
  const r = s.report;
  const benediction = r?.closingStartSeconds != null && r.closingEndSeconds != null ? (r.closingKeptSeconds ?? r.closingEndSeconds - r.closingStartSeconds) : 0;
  return (s.durationSeconds ?? 0) - (r?.closingClipSeconds ?? 0) - benediction;
}
