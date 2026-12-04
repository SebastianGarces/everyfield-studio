/**
 * Synthetic church-service media, made with ffmpeg `lavfi` only (never real sermon or congregation footage).
 *
 * A "service" is: worship song → announcements (speech) → worship song → sermon (speech segments separated by
 * long pauses, alternating loud and quiet to test loudness evening) → closing song. Speech is a voice-like
 * signal (a gliding harmonic buzz chopped into ~4 syllables a second, with word gaps and fricative noise);
 * music is a sustained chord with a kick drum. The video is `testsrc`, whose on-screen counter shows the
 * source second, so a cut is visible in a frame grab.
 */
import { join } from "node:path";
import { run } from "../src/media/ffmpeg.ts";

const SPEECH =
  "(0.6*sin(2*PI*(130+18*sin(2*PI*0.3*t))*t)+0.3*sin(4*PI*(130+18*sin(2*PI*0.3*t))*t)+0.2*sin(6*PI*130*t)+0.1*sin(8*PI*130*t))" +
  "*pow(max(0,sin(2*PI*4.2*t)),2)*gt(sin(2*PI*0.55*t+0.3),-0.7)" +
  "+0.06*(random(0)-0.5)*pow(max(0,sin(2*PI*4.2*t+1.6)),6)";
const MUSIC =
  "0.12*(sin(2*PI*261.63*t)+sin(2*PI*329.63*t)+sin(2*PI*392*t)+0.6*sin(2*PI*130.81*t))*(0.85+0.15*sin(2*PI*0.25*t))" +
  "+0.25*sin(2*PI*55*t)*exp(-8*mod(t,0.5))";

type Part = { kind: "speech" | "music" | "silence"; seconds: number; gainDb?: number };

export interface ServiceLayout {
  parts: Part[];
  /** Where the sermon really starts and ends in the raw file (first/last sermon speech). */
  sermonStartSeconds: number;
  sermonEndSeconds: number;
  /** Pauses inside the sermon (each `pauseSeconds` long). */
  sermonPauses: number;
  pauseSeconds: number;
  totalSeconds: number;
}

export function serviceLayout(opts: { songSeconds?: number; announcementSeconds?: number; segments?: number; segmentSeconds?: number; pauseSeconds?: number; outroSeconds?: number } = {}): ServiceLayout {
  const song = opts.songSeconds ?? 75; // worship songs run minutes; under a minute counts as an interlude
  const segs = opts.segments ?? 8;
  const segLen = opts.segmentSeconds ?? 10;
  const pause = opts.pauseSeconds ?? 2.5;
  const parts: Part[] = [
    { kind: "music", seconds: song },
    { kind: "silence", seconds: 1 },
    { kind: "speech", seconds: opts.announcementSeconds ?? 12 },
    { kind: "silence", seconds: 1 },
    { kind: "music", seconds: song },
    { kind: "silence", seconds: 1.5 },
  ];
  const sermonStart = parts.reduce((n, p) => n + p.seconds, 0);
  for (let i = 0; i < segs; i++) {
    if (i > 0) parts.push({ kind: "silence", seconds: pause });
    parts.push({ kind: "speech", seconds: segLen, gainDb: i % 2 ? -9 : 0 });
  }
  const sermonEnd = parts.reduce((n, p) => n + p.seconds, 0);
  parts.push({ kind: "silence", seconds: 2 }, { kind: "music", seconds: opts.outroSeconds ?? 25 });
  return {
    parts,
    sermonStartSeconds: sermonStart,
    sermonEndSeconds: sermonEnd,
    sermonPauses: segs - 1,
    pauseSeconds: pause,
    totalSeconds: parts.reduce((n, p) => n + p.seconds, 0),
  };
}

/** Render the service as a 1920x1080 30 fps H.264/AAC 48 kHz stereo MP4. */
export async function makeService(path: string, layout: ServiceLayout, size = "1920x1080"): Promise<void> {
  const inputs: string[] = [];
  const labels: string[] = [];
  layout.parts.forEach((p, i) => {
    const d = p.seconds.toFixed(3);
    const expr = p.kind === "speech" ? SPEECH : p.kind === "music" ? MUSIC : "0";
    inputs.push("-f", "lavfi", "-i", `aevalsrc=exprs='${expr}':s=48000:d=${d}`);
    labels.push(`[${i}:a]volume=${p.gainDb ?? 0}dB,aformat=channel_layouts=stereo[p${i}]`);
  });
  const n = layout.parts.length;
  const filter = `${labels.join(";")};${layout.parts.map((_, i) => `[p${i}]`).join("")}concat=n=${n}:v=0:a=1[a]`;
  await run("ffmpeg", [
    "-y", ...inputs,
    "-f", "lavfi", "-i", `testsrc=size=${size}:rate=30:duration=${layout.totalSeconds.toFixed(3)}`,
    "-filter_complex", filter,
    "-map", `${n}:v`, "-map", "[a]",
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "160k", "-ar", "48000", "-shortest",
    path,
  ]);
}

/**
 * Bumpers that deliberately do not match the sermon: the opening clip is 1280x720 at 24 fps with 44.1 kHz mono
 * audio; the closing clip is a 640x480 25 fps logo animation with no audio track at all.
 */
export async function makeBumpers(dir: string, seconds = { opening: 4, closing: 3 }): Promise<{ opening: string; closing: string }> {
  const opening = join(dir, "opening.mov");
  const closing = join(dir, "closing.mp4");
  await run("ffmpeg", [
    "-y", "-f", "lavfi", "-i", `testsrc2=size=1280x720:rate=24:duration=${seconds.opening}`,
    "-f", "lavfi", "-i", `aevalsrc=exprs='0.3*sin(2*PI*523.25*t)*exp(-2*mod(t,1))':s=44100:d=${seconds.opening}`,
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-ac", "1", "-shortest", opening,
  ]);
  await run("ffmpeg", [
    "-y", "-f", "lavfi", "-i", `smptebars=size=640x480:rate=25:duration=${seconds.closing}`,
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-an", closing,
  ]);
  return { opening, closing };
}
