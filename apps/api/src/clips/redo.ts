import { type ClipKeep, clipKeep, type ClipSummary } from "@studio/shared";

interface Window {
  startSeconds: number;
  endSeconds: number;
}

const overlap = (a: Window, b: Window) => Math.max(0, Math.min(a.endSeconds, b.endSeconds) - Math.max(a.startSeconds, b.startSeconds));

/**
 * Whether a redo may replace this clip. Redo clips replaces only clips Studio made and nobody touched; Redo this one
 * (`one`) also replaces a hand-edited clip, since the pastor asked for that clip. Posted, posting and scheduled clips
 * are never replaced.
 */
export function replaceable(clip: Pick<ClipSummary, "youtube" | "youtubeJob" | "youtubeUploading" | "handEdited">, one: boolean, now = Date.now()): boolean {
  const keep: ClipKeep | null = clipKeep(clip, now);
  return keep == null || (one && keep === "edited");
}

/**
 * The new moments a redo keeps from the picker's choices: none that overlaps a clip staying beside them (it would
 * repeat it). For Redo this one (`instead`), the single moment closest to the clip it replaces: the most overlap,
 * else the picker's first choice.
 */
export function redoPicks<P extends Window>(picks: P[], staying: Window[], instead?: Window): P[] {
  const free = picks.filter((p) => !staying.some((s) => overlap(p, s) > 0));
  if (!instead) return free;
  const best = free.reduce<P | undefined>((a, p) => (!a || overlap(p, instead) > overlap(a, instead) ? p : a), undefined);
  return best ? [best] : [];
}
