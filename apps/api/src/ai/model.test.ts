import { afterAll, describe, expect, test } from "bun:test";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { NewAiUsage } from "@studio/db";
import { metered } from "./metered.ts";
import { defaultTimeoutSeconds, localAiBackend } from "./model.ts";

describe("AI model and effort from the environment", () => {
  let dir = "";
  afterAll(() => rm(dir, { recursive: true, force: true }));

  /** A fake `claude` that saves its arguments and answers with an envelope that names no model. */
  async function fakeCli(): Promise<string> {
    dir = await mkdtemp(join(tmpdir(), "studio-ai-env-"));
    const bin = join(dir, "claude");
    const out = JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "", structured_output: { ok: true }, total_cost_usd: 0.01 });
    await Bun.write(join(dir, "out.json"), out);
    await Bun.write(bin, `#!/bin/sh\nprintf '%s\\n' "$@" > "${dir}/args"\ncat > /dev/null\ncat "${dir}/out.json"\n`);
    await chmod(bin, 0o755);
    return bin;
  }

  test("STUDIO_AI_MODEL and STUDIO_AI_EFFORT reach the CLI, and the usage row names the model", async () => {
    const bin = await fakeCli();
    const backend = await localAiBackend({ STUDIO_AI: "claude", STUDIO_CLAUDE_BIN: bin, STUDIO_AI_MODEL: "opus", STUDIO_AI_EFFORT: "Medium" });
    expect(backend?.name).toBe("Claude opus, medium effort (local CLI)");
    const rows: NewAiUsage[] = [];
    await metered(backend!, async (r) => void rows.push(r), { sermonId: null }).generate({ feature: "clip_judge", system: "s", prompt: "p", schema: {} });
    const args = (await Bun.file(join(dir, "args")).text()).split("\n");
    expect(args.slice(args.indexOf("--model"), args.indexOf("--model") + 4)).toEqual(["--model", "opus", "--effort", "medium"]);
    expect(rows[0]).toMatchObject({ model: "opus", backend: "Claude opus, medium effort (local CLI)", costUsd: 0.01, ok: true });
  });

  test("unset: opus at medium effort with a 600 s timeout; haiku via env runs at its own default effort", async () => {
    const bin = await fakeCli();
    const cases = [
      [{}, "Claude opus, medium effort (local CLI)", ["--model", "opus", "--effort", "medium"]],
      [{ STUDIO_AI_EFFORT: "turbo" }, "Claude opus, medium effort (local CLI)", ["--model", "opus", "--effort", "medium"]],
      [{ STUDIO_AI_MODEL: "haiku" }, "Claude haiku (local CLI)", ["--model", "haiku", "--tools"]],
    ] as const;
    for (const [env, name, flags] of cases) {
      const backend = await localAiBackend({ STUDIO_AI: "claude", STUDIO_CLAUDE_BIN: bin, ...env });
      expect(backend?.name).toBe(name);
      await metered(backend!, async () => {}, { sermonId: null }).generate({ feature: "clip_judge", system: "s", prompt: "p", schema: {} });
      const args = (await Bun.file(join(dir, "args")).text()).split("\n");
      expect(args.slice(args.indexOf("--model"), args.indexOf("--model") + flags.length)).toEqual([...flags]);
    }
    expect(defaultTimeoutSeconds("opus")).toBe(600);
    expect(defaultTimeoutSeconds("haiku")).toBe(180);
  });
});
