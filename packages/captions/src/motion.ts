import { CAPTION_STYLES, titleShown } from "./styles.ts";
import { buildTimeline, frameState, styleState } from "./timing.ts";
import type { CaptionLayerProps, CaptionStyleId } from "./types.ts";

/**
 * Most frames of a caption layer repeat the one before: captions only change when a word starts, and the entrance
 * animations are short. The renderer draws only the frames whose picture can differ and repeats the rest (the PNG
 * sequence keeps one file per frame, so timing stays frame-exact). This is what keeps Remotion under 2x today.
 *
 * A frame's key is everything that can change the picture. Animations are covered by windows: every spring and fade
 * in the styles settles within 36 frames (measured), and each window is MOTION_FRAMES long. When a style gains an
 * animation, add it here; the test that renders every frame and compares repeats pixel for pixel catches a miss.
 */
export const MOTION_FRAMES = 60;

export function frameKeys(id: CaptionStyleId, props: CaptionLayerProps): string[] {
  const t = buildTimeline(props.lines, props.fps);
  const n = Math.max(1, Math.round(props.durationSeconds * props.fps));
  const f = (s: number) => Math.round(s * props.fps);
  const windows: number[] = [];
  // Title entrances (slide, fade, spring) start at frame 0.
  if (titleShown(id, props)) windows.push(0);
  // On air lower third: in at 0.3 s, out at 6.5 s (OnAir.tsx).
  if (id === "OnAir" && (props.speaker?.trim() || props.brand?.name?.trim())) windows.push(f(0.3), f(6.5));
  // Scripture card or tag: springs in and out.
  if (props.scripture?.reference.trim()) windows.push(f(props.scripture.startSeconds), f(props.scripture.endSeconds));
  const moving = (x: number) => windows.some((w) => x >= w - 1 && x < w + MOTION_FRAMES);
  const reveal = CAPTION_STYLES[id].reveal;
  const keys: string[] = [];
  for (let x = 0; x < n; x++) {
    const st = styleState(t, reveal, x);
    const since = frameState(t, x).sinceActive;
    // Pop springs each word in; Clean fades each word in over 3 frames.
    const wordMotion = st.active == null ? 0 : id === "Pop" ? Math.min(since, MOTION_FRAMES) : id === "Clean" ? Math.min(since, 4) : 0;
    keys.push(moving(x) ? `m${x}` : `${st.shown.join(",")}|${st.active}|${wordMotion}`);
  }
  return keys;
}

/** The frames to draw: each frame whose key differs from the frame before (frame 0 always). */
export function uniqueFrames(id: CaptionStyleId, props: CaptionLayerProps): number[] {
  const keys = frameKeys(id, props);
  return keys.flatMap((k, x) => (x === 0 || k !== keys[x - 1] ? [x] : []));
}
