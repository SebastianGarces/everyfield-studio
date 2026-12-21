import { describe, expect, test } from "bun:test";
import { Glob } from "bun";
import { join, relative } from "node:path";
import type { NewAiUsage } from "@studio/db";
import { metered } from "./metered.ts";
import { AiError, type AiBackend } from "./model.ts";

/**
 * Every language-model call goes through `metered()` (ai/metered.ts), which records it in `ai_usage`. This file
 * fails when code goes around it: a provider call outside the backend file, a backend used without the wrapper,
 * or a hand-made `AiModel`.
 */
const ROOT = join(import.meta.dir, "../../../..");
const SCANNED = ["apps/api/src", "apps/api/scripts", "apps/web/src", "packages/shared/src", "packages/db/src"];
const BACKEND_FILE = "apps/api/src/ai/model.ts";
const WRAPPER_FILE = "apps/api/src/ai/metered.ts";

/** The rules, as (file, source) → problems. Exported to the self-test below so it can be shown to fail. */
export function bypasses(file: string, source: string): string[] {
  const out: string[] = [];
  // Code only: a comment may name a flag or a function.
  const src = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
  // 1. Only the backend file talks to a provider: the CLI's print-mode flags, an SDK, or the HTTP API.
  if (file !== BACKEND_FILE && /--output-format|--output-schema|--json-schema|api\.openai\.com|@anthropic-ai\/|api\.anthropic\.com|\bspawn\w*\([^)]*["'`](?:claude|codex)["'`]/.test(src)) {
    out.push(`${file} calls a language model directly; add a backend in ${BACKEND_FILE} and call it through metered()`);
  }
  // 2. Only the wrapper runs a backend.
  if (file !== WRAPPER_FILE && /\.complete\(/.test(src)) out.push(`${file} runs an AI backend without metered()`);
  // 3. Only the wrapper makes an AiModel (an object with generate()).
  if (file !== WRAPPER_FILE && /(?<![.\w])generate\s*\(\s*\{|\bgenerate\s*:\s*(async\s*)?\(/.test(src)) out.push(`${file} defines its own AiModel; get one from metered()`);
  // 4. Code that builds a CLI backend hands it to metered() (the worker passes it to handlers, which do).
  if (file !== BACKEND_FILE && /\b(?:claudeCli|codexCli)\(/.test(src) && !/\bmetered\(/.test(src)) out.push(`${file} builds a CLI backend but never wraps it in metered()`);
  return out;
}

describe("every AI call goes through the metered wrapper", () => {
  test("no source file calls a model around metered()", async () => {
    const problems: string[] = [];
    for (const dir of SCANNED) {
      for await (const path of new Glob("**/*.{ts,tsx}").scan({ cwd: join(ROOT, dir), absolute: true })) {
        if (/\.test\.tsx?$|\/node_modules\//.test(path)) continue;
        problems.push(...bypasses(relative(ROOT, path), await Bun.file(path).text()));
      }
    }
    expect(problems).toEqual([]);
  });

  test("the scan catches each kind of bypass", () => {
    const f = "apps/api/src/clips/sneaky.ts";
    expect(bypasses(f, `Bun.spawn([bin, "-p", "--output-format", "json"])`)).toHaveLength(1);
    expect(bypasses(f, `Bun.spawn(["codex", "exec", "-"])`)).toHaveLength(1);
    expect(bypasses(f, `import Anthropic from "@anthropic-ai/sdk";`)).toHaveLength(1);
    expect(bypasses(f, `const { output } = await backend.complete(input);`)).toHaveLength(1);
    expect(bypasses(f, `const m: AiModel = { name: "x", async generate({ prompt }) { return 1; } };`)).toHaveLength(1);
    expect(bypasses(f, `const judge = clipJudge(claudeCli({ bin }));`)).toHaveLength(1);
    expect(bypasses(f, `const judge = clipJudge(metered(claudeCli({ bin }), sink, scope));`)).toEqual([]);
    expect(bypasses(f, `/** Sent to the CLI as \`--json-schema\`. */\nawait model.generate({ feature: "clip_judge", ...input });`)).toEqual([]);
  });

  test("the wrapper records each call: what the backend reported on success, the error and its usage on failure", async () => {
    const rows: NewAiUsage[] = [];
    const usage = { model: "m-1", inputTokens: 10, outputTokens: 5, cacheReadTokens: 1, cacheCreationTokens: 2, costUsd: 0.001 };
    let fail = false;
    const backend: AiBackend = {
      name: "fake backend",
      async complete() {
        if (fail) throw new AiError("the Claude CLI reported an error (error_max_turns)", { ...usage, costUsd: 0.0005 });
        return { output: { ok: true }, usage };
      },
    };
    const model = metered(backend, async (r) => void rows.push(r), { sermonId: "00000000-0000-4000-8000-000000000001" });
    const input = { system: "s", prompt: "p", schema: {} };
    expect(await model.generate({ feature: "clip_judge", ...input })).toEqual({ ok: true });
    fail = true;
    await expect(model.generate({ feature: "publishing_copy", ...input })).rejects.toThrow("error_max_turns");
    expect(rows).toMatchObject([
      { feature: "clip_judge", sermonId: "00000000-0000-4000-8000-000000000001", backend: "fake backend", ...usage, ok: true, error: null },
      { feature: "publishing_copy", costUsd: 0.0005, ok: false, error: "the Claude CLI reported an error (error_max_turns)" },
    ]);
    expect(rows.every((r) => typeof r.durationMs === "number" && r.durationMs >= 0)).toBe(true);
  });
});
