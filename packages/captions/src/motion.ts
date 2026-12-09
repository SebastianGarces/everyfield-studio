import { CAPTION_STYLES, LOWER_THIRD_SECONDS, titleShown } from "./styles.ts";
import { buildTimeline, frameState, styleState } from "./timing.ts";
import type { CaptionLayerProps, CaptionStyleId } from "./types.ts";

/**
 * Most frames of a caption layer repeat the one before: captions only change when a word starts, and the entrance
 * animations are short. The renderer draws only the frames whose picture can differ and repeats the rest (the PNG
 * sequence keeps one file per frame, so timing stays frame-exact). This is what keeps every style but Pop under 2x
 * (Pop, opt-in, is about 2.3x).
 *
 * A frame's key is everything that can change the picture. Animations are covered by windows of MOTION_SECONDS.
 * Springs run on time (frame / fps), so they take more frames at higher frame rates: the slowest one (Pop's title
 * pill) settles in about 1.03 s, i.e. 31 frames at 29.97 fps and 62 at 59.94. Windows are sized in seconds for that
 * reason. Every spring's config is in SPRINGS, and motion.test.ts checks each settles inside the window at the common
 * frame rates. When a style gains an animation, add it here; the test that renders every frame and compares repeats
 * pixel for pixel catches a miss.
 */
export const MOTION_SECONDS = 1.5;

/** The animation window in frames at this frame rate. */
export const motionFrames = (fps: number) => Math.ceil(MOTION_SECONDS * fps);

/**
 * Pop's word spring is cut at POP_WORD_SECONDS and lands on 1 there: by then it is within about 1% of rest (about 1 px
 * at each edge of the widest word), and words in a sermon are usually closer than that, so the cut rarely shows. It
 * caps how many frames a word that is held longer has to draw.
 */
export const POP_WORD_SECONDS = 0.5;
export const popWordFrames = (fps: number) => Math.ceil(POP_WORD_SECONDS * fps);

/** Every spring the styles use (Remotion spring configs), so motion.ts and its test see the same ones. */
export const SPRINGS = {
  /** Lower third and scripture card/tag sliding in and out (common.tsx `inOut`). */
  inOut: { damping: 16 },
  /** Pop's title pill. */
  popTitle: { damping: 14 },
  /** Pop's word, from the word's start frame. */
  popWord: { damping: 10, stiffness: 220, mass: 0.6 },
} as const;

export function frameKeys(id: CaptionStyleId, props: CaptionLayerProps): string[] {
  const t = buildTimeline(props.lines, props.fps);
  const n = Math.max(1, Math.round(props.durationSeconds * props.fps));
  const f = (s: number) => Math.round(s * props.fps);
  const motion = motionFrames(props.fps);
  const windows: number[] = [];
  // Title entrances (slide, fade, spring) start at frame 0.
  if (titleShown(id, props)) windows.push(0);
  // On air lower third: in and out at LOWER_THIRD_SECONDS (OnAir.tsx draws from the same constant).
  if (id === "OnAir" && (props.speaker?.trim() || props.brand?.name?.trim())) windows.push(f(LOWER_THIRD_SECONDS.from), f(LOWER_THIRD_SECONDS.to));
  // Scripture card or tag: springs in and out.
  if (props.scripture?.reference.trim()) windows.push(f(props.scripture.startSeconds), f(props.scripture.endSeconds));
  const moving = (x: number) => windows.some((w) => x >= w - 1 && x < w + motion);
  const reveal = CAPTION_STYLES[id].reveal;
  const keys: string[] = [];
  for (let x = 0; x < n; x++) {
    const st = styleState(t, reveal, x);
    const since = frameState(t, x).sinceActive;
    // Pop springs each word in; Clean fades each word in over 3 frames.
    const wordMotion = st.active == null ? 0 : id === "Pop" ? Math.min(since, popWordFrames(props.fps)) : id === "Clean" ? Math.min(since, 4) : 0;
    keys.push(moving(x) ? `m${x}` : `${st.shown.join(",")}|${st.active}|${wordMotion}`);
  }
  return keys;
}

/** The frames to draw: each frame whose key differs from the frame before (frame 0 always). */
export function uniqueFrames(id: CaptionStyleId, props: CaptionLayerProps): number[] {
  const keys = frameKeys(id, props);
  return keys.flatMap((k, x) => (x === 0 || k !== keys[x - 1] ? [x] : []));
}
