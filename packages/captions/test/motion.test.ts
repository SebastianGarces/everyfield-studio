import { describe, expect, test } from "bun:test";
import { spring } from "remotion";
import { MOTION_SECONDS, motionFrames, popWordFrames, SPRINGS } from "../src/index.ts";

/** The first frame from which the spring stays within 1e-3 of 1 (settledSpring snaps it to 1 from there). */
function settleFrame(config: (typeof SPRINGS)[keyof typeof SPRINGS], fps: number): number {
  let last = 0;
  for (let x = 1; x < fps * 10; x++) if (Math.abs(spring({ frame: x, fps, config }) - 1) >= 1e-3) last = x;
  return last + 1;
}

describe("motion windows", () => {
  // Phone and camera rates: springs run on time, so 59.94 fps needs about twice the frames of 29.97.
  const rates = [24000 / 1001, 24, 25, 30000 / 1001, 30, 50, 60000 / 1001, 60];

  test.each(Object.keys(SPRINGS) as (keyof typeof SPRINGS)[])("spring %s settles inside the window at every common frame rate", (name) => {
    for (const fps of rates) {
      // A window starting at w covers frames w-1 .. w+motionFrames-1, i.e. spring frames up to motionFrames-1.
      const settle = settleFrame(SPRINGS[name], fps);
      expect({ name, fps, inside: settle <= motionFrames(fps) - 1, settle }).toEqual({ name, fps, inside: true, settle });
      // And with room to spare, so a slightly slower spring doesn't fall straight off the edge.
      expect(settle / fps).toBeLessThan(MOTION_SECONDS * 0.8);
    }
  });

  test("Pop's word spring is cut where it is within 1% of rest, at every common frame rate (the look is kept)", () => {
    for (const fps of rates) {
      let worst = 0;
      for (let x = popWordFrames(fps); x < fps * 3; x++) worst = Math.max(worst, Math.abs(spring({ frame: x, fps, config: SPRINGS.popWord }) - 1));
      expect({ fps, worst: worst < 0.0115 }).toEqual({ fps, worst: true });
    }
  });

  test("the window is sized in seconds", () => {
    expect(motionFrames(30000 / 1001)).toBe(Math.ceil(MOTION_SECONDS * (30000 / 1001)));
    expect(motionFrames(60000 / 1001)).toBeGreaterThanOrEqual(2 * motionFrames(30000 / 1001) - 1);
  });
});
