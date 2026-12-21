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

test("AC:AI-CODEX defaults to isolated Astra medium, meters the final answer and reports failures", async () => {
  const dir = await mkdtemp(join(tmpdir(), "studio-codex-test-"));
  const bin = join(dir, "codex");
  try {
    const env = { STUDIO_CODEX_BIN: bin };
    for (const mode of ["off", "unknown", "none", "false", "0"]) {
      expect(await localAiBackend({ ...env, STUDIO_AI: mode })).toBeNull();
    }
    expect(await localAiBackend({ ...env, NODE_ENV: "test" })).toBeNull();
    expect(await localAiBackend(env)).toBeNull();
    await Bun.write(bin, `#!/bin/sh
printf '%s\\n' "$@" > "${dir}/args"
cat > "${dir}/stdin"
while [ "$#" -gt 0 ]; do
  case "$1" in
    --output-schema) cp "$2" "${dir}/schema" ;;
    -o) echo '{"title":"Done"}' > "$2" ;;
  esac
  shift
done
echo '{"type":"turn.completed","usage":{"input_tokens":42,"cached_input_tokens":12,"output_tokens":8}}'
`);
    await chmod(bin, 0o755);
    const backend = (await localAiBackend(env))!;
    const rows: NewAiUsage[] = [];
    const model = metered(backend, async r => void rows.push(r), { sermonId: null });
    const input = { system: "Write copy", prompt: "sample transcript", schema: { type: "object" }, feature: "youtube_copy" } as const;
    expect(await model.generate(input)).toEqual({ title: "Done" });
    const args = (await Bun.file(join(dir, "args")).text()).trim().split("\n");
    expect(args[0]).toBe("exec");
    expect(args.at(-1)).toBe("-");
    for (const arg of ["--json", "--ephemeral", "--skip-git-repo-check", "--ignore-user-config", "model_reasoning_effort=medium", "approval_policy=never"]) expect(args).toContain(arg);
    expect(args[args.indexOf("-m") + 1]).toBe("gpt-6.3-astra");
    expect(args[args.indexOf("-s") + 1]).toBe("read-only");
    expect(await Bun.file(args[args.indexOf("-o") + 1]!).exists()).toBe(false);
    expect(await Bun.file(join(dir, "schema")).json()).toEqual(input.schema);
    expect(await Bun.file(join(dir, "stdin")).text()).toContain(input.prompt);
    expect(rows[0]).toMatchObject({ model: "gpt-6.3-astra", inputTokens: 30, cacheReadTokens: 12, outputTokens: 8, costUsd: null });
    expect((await localAiBackend({ ...env, STUDIO_AI: "chatgpt", STUDIO_AI_MODEL: "custom", STUDIO_AI_EFFORT: "high" }))?.name).toContain("custom, high");
    for (const [script, reason] of [
      [`echo '{"type":"turn.failed","error":{"message":"Sign in again"}}'; exit 1`, "Sign in again"],
      ['while [ "$1" != "-o" ]; do shift; done; echo broken > "$2"', "not JSON"],
      ["exec sleep 5", "timed out"],
    ] as const) {
      await Bun.write(bin, "#!/bin/sh\ncat >/dev/null\n" + script);
      const selected = await localAiBackend({ ...env, STUDIO_AI: "codex", STUDIO_AI_TIMEOUT_SECONDS: "0.3" });
      await expect(metered(selected!, async () => {}, { sermonId: null }).generate(input)).rejects.toThrow(reason);
    }
    await expect(model.generate(input, { signal: AbortSignal.timeout(50) })).rejects.toThrow(/timeout|timed out/i);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
