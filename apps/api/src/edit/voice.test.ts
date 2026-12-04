import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeLevels, readWavLevels } from "./analysis.ts";
import { detectSermon } from "./boundaries.ts";
import { findSermon } from "./find-sermon.ts";
import { VOICE_BANDS, type VoiceTrack, voiceSpan } from "./voice.ts";

/**
 * A full service in miniature, made with ffmpeg lavfi: a chord (worship), a bright "host" voice reading
 * announcements, a dark "preacher" voice, the host again, a chord. Both voices are noise cut into syllables, so
 * the audio pass hears one unbroken block of speech, the way it heard two real 2-hour services; only the voice
 * tells them apart.
 */
const SEGMENTS = [
  { kind: "music", seconds: 60 },
  { kind: "host", seconds: 120 },
  { kind: "preacher", seconds: 360 },
  { kind: "host", seconds: 60 },
  { kind: "music", seconds: 60 },
] as const;
const PREACHER_FROM = 180;
const PREACHER_TO = 540;

let dir = "";
let wav = "";
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "studio-voice-"));
  wav = join(dir, "service.wav");
  const syllables = "aeval='val(0)*if(lt(mod(t\\,0.25)\\,0.16)\\,1\\,0.005)'";
  const sources = SEGMENTS.map((s, i) => {
    if (s.kind === "music") return `aevalsrc='0.2*sin(2*PI*220*t)+0.2*sin(2*PI*277*t)+0.2*sin(2*PI*330*t)':s=16000:d=${s.seconds}[s${i}]`;
    const shape = s.kind === "host" ? "highpass=f=1800,highpass=f=1800" : "lowpass=f=600,lowpass=f=600";
    return `anoisesrc=color=pink:sample_rate=16000:duration=${s.seconds}:seed=${i + 1},${shape},${syllables},volume=4[s${i}]`;
  });
  const graph = `${sources.join(";")};${SEGMENTS.map((_, i) => `[s${i}]`).join("")}concat=n=${SEGMENTS.length}:v=0:a=1[out]`;
  const proc = Bun.spawn(["ffmpeg", "-nostdin", "-v", "error", "-y", "-filter_complex", graph, "-map", "[out]", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", wav], { stderr: "pipe" });
  if ((await proc.exited) !== 0) throw new Error(await new Response(proc.stderr).text());
});
afterAll(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

describe("BUG-raw-service: the sermon is the preacher's voice, not the whole block of speech", () => {
  test("AC:EDIT-2 the host's announcements before and closing after are not kept, though no music separates them", async () => {
    const analysis = analyzeLevels(await readWavLevels(wav));
    const audio = detectSermon(analysis);
    // The audio pass alone keeps the host at both ends: the bug on real full services.
    expect(audio.startSeconds).toBeLessThan(PREACHER_FROM - 100);
    expect(audio.endSeconds).toBeGreaterThan(PREACHER_TO + 50);

    const { boundaries } = await findSermon({ analysis, wavPath: wav, workDir: dir, transcriber: null });
    expect(Math.abs(boundaries.startSeconds - PREACHER_FROM)).toBeLessThan(2);
    expect(Math.abs(boundaries.endSeconds - PREACHER_TO)).toBeLessThan(2);
  });
});

describe("voice span", () => {
  // Prints straight from a script of who speaks when: each voice a fixed spectral shape plus a little jitter.
  const shape = (tilt: number) => Float32Array.from({ length: VOICE_BANDS }, (_, k) => tilt * (k - VOICE_BANDS / 2) * 0.2);
  const track = (script: { seconds: number; tilt: number | null }[]): VoiceTrack => {
    let seed = 7;
    const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.3;
    const prints: (Float32Array | null)[] = [];
    for (const part of script) for (let i = 0; i < part.seconds; i++) prints.push(part.tilt === null ? null : shape(part.tilt).map((x) => x + rand()));
    return { startSeconds: 1000, prints };
  };

  test("a minute-long quote in another voice and applause inside the sermon do not end it; minutes of the host do", () => {
    const t = track([
      { seconds: 300, tilt: 1 }, // host: announcements, offering, introduction
      { seconds: 9, tilt: null }, // applause read as no voice
      { seconds: 900, tilt: -1 }, // sermon
      { seconds: 60, tilt: 0.8 }, // a video testimony in another voice
      { seconds: 12, tilt: null },
      { seconds: 900, tilt: -1 }, // sermon
      { seconds: 400, tilt: 1 }, // host closes the service
    ]);
    const span = voiceSpan(t, { startSeconds: 1000, endSeconds: 1000 + t.prints.length });
    expect(span).not.toBeNull();
    expect(Math.abs(span!.startSeconds - 1309)).toBeLessThanOrEqual(2);
    expect(Math.abs(span!.endSeconds - (1309 + 900 + 72 + 900))).toBeLessThanOrEqual(2);
  });
});
