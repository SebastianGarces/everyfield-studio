import { existsSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { spawnTracked } from "../media/children.ts";

/**
 * The language model behind the AI features (clip judge, publishing copy). One call: a system prompt, a user
 * prompt and a JSON Schema in; the model's JSON answer out (unvalidated: each feature checks it with its own
 * rules). The first adapter is the local Claude Code CLI on the operator's subscription; an API-backed agent can
 * replace it by implementing this interface.
 */
export interface AiModel {
  /** Shown in job steps, e.g. "Claude haiku (local CLI)". */
  readonly name: string;
  generate(input: { system: string; prompt: string; schema: Record<string, unknown> }, opts?: { signal?: AbortSignal }): Promise<unknown>;
}

/** Finds the model to use; null means the AI features are off. Injected so tests can supply one. */
export type AiModelSource = () => Promise<AiModel | null>;

/** A model failure, with a short reason for the job step ("timed out after 180 s"). */
export class AiError extends Error {}

/** A JSON Schema for `--json-schema`, from a zod schema. */
export function jsonSchemaOf(schema: z.ZodType): Record<string, unknown> {
  // Without "$schema": the Claude CLI's validator rejects zod's draft 2020-12 header ("no schema with key or ref").
  const { $schema: _, ...rest } = z.toJSONSchema(schema) as Record<string, unknown>;
  return rest;
}

/**
 * The CLI's `--output-format json` envelope: `structured_output` holds the answer when `--json-schema` is used.
 * An older CLI only puts it in `result` as text, so that is parsed as a fallback.
 */
const Envelope = z.object({
  type: z.literal("result"),
  subtype: z.string(),
  is_error: z.boolean(),
  result: z.string().optional(),
  structured_output: z.unknown().optional(),
});

export function parseCliOutput(stdout: string): unknown {
  let json: unknown;
  try {
    json = JSON.parse(stdout);
  } catch {
    throw new AiError("the Claude CLI did not print JSON");
  }
  const env = Envelope.safeParse(json);
  if (!env.success) throw new AiError("the Claude CLI printed an unexpected result");
  const { is_error, subtype, result, structured_output } = env.data;
  if (is_error || subtype !== "success") throw new AiError(`the Claude CLI reported an error (${subtype}${result ? `: ${oneLine(result, 120)}` : ""})`);
  if (structured_output !== undefined && structured_output !== null) return structured_output;
  try {
    return JSON.parse((result ?? "").replace(/^```(?:json)?\s*|\s*```$/g, ""));
  } catch {
    throw new AiError("the Claude CLI's answer was not JSON");
  }
}

export interface ClaudeCliOptions {
  bin: string;
  /** A small, fast model by default. */
  model?: string;
  timeoutMs?: number;
}

/**
 * The local Claude Code CLI: `claude -p --output-format json --json-schema … --tools ""`, prompt on stdin.
 *
 * - No tools, no MCP servers, no saved session; run from the temp folder so no project instructions load.
 * - `ANTHROPIC_API_KEY` is removed from the child's environment, so it always uses the signed-in subscription
 *   and never bills the API.
 * - Started through `spawnTracked` with the job's signal: a worker shutdown kills it like ffmpeg.
 */
export function claudeCli(opts: ClaudeCliOptions): AiModel {
  const model = opts.model ?? "haiku";
  const timeoutMs = opts.timeoutMs ?? 180_000;
  return {
    name: `Claude ${model} (local CLI)`,
    async generate({ system, prompt, schema }, { signal } = {}) {
      if (!existsSync(opts.bin)) throw new AiError("the Claude Code CLI is not installed");
      const timeout = AbortSignal.timeout(timeoutMs);
      const both = signal ? AbortSignal.any([signal, timeout]) : timeout;
      const { ANTHROPIC_API_KEY: _drop, ...childEnv } = process.env;
      const args = [
        opts.bin, "-p",
        "--output-format", "json",
        "--model", model,
        "--tools", "",
        "--strict-mcp-config",
        "--no-session-persistence",
        "--system-prompt", system,
        "--json-schema", JSON.stringify(schema),
      ];
      let proc;
      try {
        proc = await spawnTracked(() =>
          Bun.spawn(args, {
            cwd: tmpdir(),
            env: childEnv,
            stdin: new Blob([prompt]),
            stdout: "pipe",
            stderr: "pipe",
            signal: both,
            killSignal: "SIGKILL",
          }),
        );
      } catch (err) {
        throw new AiError(`the Claude CLI did not start (${err instanceof Error ? err.message : String(err)})`);
      }
      // Raced with the abort: a killed CLI's own children can hold its stdout open, so reading it may never end.
      const output = await Promise.race([
        Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]),
        new Promise<null>((resolve) => (both.aborted ? resolve(null) : both.addEventListener("abort", () => resolve(null), { once: true }))),
      ]);
      signal?.throwIfAborted(); // worker shutdown: not a model failure, the job is handed back
      if (!output || timeout.aborted) throw new AiError(`timed out after ${Math.round(timeoutMs / 1000)} s`);
      const [stdout, stderr, code] = output;
      if (code !== 0) {
        const why = oneLine(stderr || stdout, 160);
        throw new AiError(`the Claude CLI exited ${code}${why ? ` (${why})` : ""}`);
      }
      return parseCliOutput(stdout);
    },
  };
}

/**
 * The model this machine runs. Off unless `STUDIO_AI=claude`, so tests and machines without Claude Code never
 * spawn it. The CLI is `STUDIO_CLAUDE_BIN`, else `claude` on PATH, else `~/.local/bin/claude`; a missing CLI
 * still returns a model, whose failure shows as "AI … unavailable" and falls back.
 */
export async function localAiModel(env: Record<string, string | undefined> = process.env): Promise<AiModel | null> {
  if (env.STUDIO_AI !== "claude") return null;
  const bin = env.STUDIO_CLAUDE_BIN || Bun.which("claude") || join(homedir(), ".local", "bin", "claude");
  const timeout = Number(env.STUDIO_AI_TIMEOUT_SECONDS);
  return claudeCli({ bin, model: env.STUDIO_AI_MODEL || "haiku", timeoutMs: timeout > 0 ? timeout * 1000 : undefined });
}

/** Why a model call failed, for a job step: the AiError's message, or a generic phrase for anything else. */
export const failureReason = (err: unknown) => (err instanceof AiError ? err.message : "it failed unexpectedly");

export const oneLine = (s: string, max: number) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};
