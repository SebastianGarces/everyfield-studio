import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { whisperModelPath } from "./transcriber.ts";

// Regression: the app was restarted from a shell that never exported STUDIO_WHISPER_MODEL, so clips said
// "none is set up on this computer" although whisper.cpp and the model were installed.
describe("whisper model discovery", () => {
  const home = mkdtempSync(join(tmpdir(), "studio-home-"));
  const models = join(home, "models", "whisper");
  mkdirSync(models, { recursive: true });
  const base = join(models, "ggml-base.en.bin");
  writeFileSync(base, "fake model");
  afterAll(() => rmSync(home, { recursive: true, force: true }));

  test("unset variable: the model in ~/models/whisper is used", async () => {
    expect(await whisperModelPath({ HOME: home })).toBe(base);
  });

  test("a leading ~ is the home folder", async () => {
    expect(await whisperModelPath({ HOME: home, STUDIO_WHISPER_MODEL: "~/models/whisper/ggml-base.en.bin" })).toBe(base);
  });

  test("a set variable wins, and one that names no file finds nothing", async () => {
    expect(await whisperModelPath({ HOME: home, STUDIO_WHISPER_MODEL: base })).toBe(base);
    expect(await whisperModelPath({ HOME: home, STUDIO_WHISPER_MODEL: join(home, "missing.bin") })).toBeNull();
  });

  test("under bun test nothing is discovered unless the variable is set", async () => {
    expect(await whisperModelPath({ HOME: home, NODE_ENV: "test" })).toBeNull();
    expect(await whisperModelPath({ HOME: join(home, "empty") })).toBeNull();
  });
});
