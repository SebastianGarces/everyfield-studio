import { existsSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { AiFeature } from "@studio/shared";
import { z } from "zod";
import { spawnTracked } from "../media/children.ts";

/**
 * The language model behind the AI features (clip judge, publishing copy). Two layers:
 *
 * - `AiBackend`: one provider (today the local Claude Code CLI; an API client later). It runs one call and
 *   reports what it used. Features never hold a backend.
 * - `AiModel`: what features call. The only way to get one is `metered()` (`ai/metered.ts`), which records every
 *   call in `ai_usage` (feature, sermon, model, tokens, cost, duration, success). `ai/wrapper.test.ts` fails if a
 *   call goes around it.
 *
 * One call: a system prompt, a user prompt and a JSON Schema in; the model's JSON answer out (unvalidated: each
 * feature checks it with its own rules).
 */
export interface AiInput {
  system: string;
  prompt: string;
  schema: Record<string, unknown>;
}

export interface AiModel {
  /** Shown in job steps, e.g. "Claude haiku (local CLI)". */
  readonly name: string;
  generate(input: AiInput & { feature: AiFeature }, opts?: { signal?: AbortSignal }): Promise<unknown>;
}

/** What one call used, as the provider reported it. Unknown fields are null (a call that never answered). */
export interface AiUsageReport {
  model: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheCreationTokens: number | null;
  /** The provider's own cost figure in USD (for the CLI: `total_cost_usd`, the API list-price equivalent). */
  costUsd: number | null;
}

export const NO_USAGE: AiUsageReport = { model: null, inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheCreationTokens: null, costUsd: null };

export interface AiBackend {
  readonly name: string;
  /** The configured model (e.g. "opus"): recorded when the provider's answer doesn't say which model ran. */
  readonly model?: string;
  /** Run one call. Throws `AiError` (with `usage` when the provider still reported it). Only `metered()` calls this. */
  complete(input: AiInput, opts?: { signal?: AbortSignal }): Promise<{ output: unknown; usage: AiUsageReport }>;
}

/** Finds the backend to use; null means the AI features are off. Injected so tests can supply one. */
export type AiBackendSource = () => Promise<AiBackend | null>;

/** A model failure, with a short reason for the job step ("timed out after 180 s") and what it used, if known. */
export class AiError extends Error {
  constructor(
    message: string,
    readonly usage: AiUsageReport = NO_USAGE,
  ) {
    super(message);
  }
}

/** A JSON Schema for `--json-schema`, from a zod schema. */
export function jsonSchemaOf(schema: z.ZodType): Record<string, unknown> {
  // Without "$schema": the Claude CLI's validator rejects zod's draft 2020-12 header ("no schema with key or ref").
  const { $schema: _, ...rest } = z.toJSONSchema(schema) as Record<string, unknown>;
  return rest;
}

/**
 * The CLI's `--output-format json` envelope: `structured_output` holds the answer when `--json-schema` is used.
 * An older CLI only puts it in `result` as text, so that is parsed as a fallback. `modelUsage` sums every turn of
 * the call per model (structured output can take two turns; `usage` alone is the last one).
 */
const ModelUsage = z.object({
  inputTokens: z.number().optional(),
  outputTokens: z.number().optional(),
  cacheReadInputTokens: z.number().optional(),
  cacheCreationInputTokens: z.number().optional(),
  costUSD: z.number().optional(),
});
const Envelope = z.object({
  type: z.literal("result"),
  subtype: z.string(),
  is_error: z.boolean(),
  result: z.string().optional(),
  structured_output: z.unknown().optional(),
  total_cost_usd: z.number().optional(),
  usage: z
    .object({
      input_tokens: z.number().optional(),
      output_tokens: z.number().optional(),
      cache_read_input_tokens: z.number().optional(),
      cache_creation_input_tokens: z.number().optional(),
    })
    .optional(),
  modelUsage: z.record(z.string(), ModelUsage).optional(),
});
type Envelope = z.infer<typeof Envelope>;

/** Tokens and cost from the envelope: summed over `modelUsage` when present, else the top-level `usage`. */
export function usageOf(env: Envelope): AiUsageReport {
  const per = Object.entries(env.modelUsage ?? {});
  if (per.length) {
    const sum = (k: keyof z.infer<typeof ModelUsage>) => per.reduce((n, [, u]) => n + (u[k] ?? 0), 0);
    return {
      model: per.map(([m]) => m).join(", "),
      inputTokens: sum("inputTokens"),
      outputTokens: sum("outputTokens"),
      cacheReadTokens: sum("cacheReadInputTokens"),
      cacheCreationTokens: sum("cacheCreationInputTokens"),
      costUsd: env.total_cost_usd ?? sum("costUSD"),
    };
  }
  const u = env.usage;
  return {
    model: null,
    inputTokens: u?.input_tokens ?? null,
    outputTokens: u?.output_tokens ?? null,
    cacheReadTokens: u?.cache_read_input_tokens ?? null,
    cacheCreationTokens: u?.cache_creation_input_tokens ?? null,
    costUsd: env.total_cost_usd ?? null,
  };
}

/** The answer and what the call used. A CLI error result still reports its usage (on the thrown `AiError`). */
export function parseCliOutput(stdout: string): { output: unknown; usage: AiUsageReport } {
  let json: unknown;
  try {
    json = JSON.parse(stdout);
  } catch {
    throw new AiError("the Claude CLI did not print JSON");
  }
  const env = Envelope.safeParse(json);
  if (!env.success) throw new AiError("the Claude CLI printed an unexpected result");
  const usage = usageOf(env.data);
  const { is_error, subtype, result, structured_output } = env.data;
  if (is_error || subtype !== "success") throw new AiError(`the Claude CLI reported an error (${subtype}${result ? `: ${oneLine(result, 120)}` : ""})`, usage);
  if (structured_output !== undefined && structured_output !== null) return { output: structured_output, usage };
  try {
    return { output: JSON.parse((result ?? "").replace(/^```(?:json)?\s*|\s*```$/g, "")), usage };
  } catch {
    throw new AiError("the Claude CLI's answer was not JSON", usage);
  }
}

/** The Claude CLI's `--effort` levels. */
export const AI_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type AiEffort = (typeof AI_EFFORTS)[number];
export const isAiEffort = (v: string): v is AiEffort => (AI_EFFORTS as readonly string[]).includes(v);

export interface ClaudeCliOptions {
  bin: string;
  /** Default: DEFAULT_AI_MODEL. */
  model?: string;
  /** `--effort`; unset leaves the CLI's default for the model. */
  effort?: AiEffort;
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
export function claudeCli(opts: ClaudeCliOptions): AiBackend {
  const model = opts.model ?? DEFAULT_AI_MODEL;
  const timeoutMs = opts.timeoutMs ?? 180_000;
  return {
    name: `Claude ${model}${opts.effort ? `, ${opts.effort} effort` : ""} (local CLI)`,
    model,
    async complete({ system, prompt, schema }, { signal } = {}) {
      if (!existsSync(opts.bin)) throw new AiError("the Claude Code CLI is not installed");
      const timeout = AbortSignal.timeout(timeoutMs);
      const both = signal ? AbortSignal.any([signal, timeout]) : timeout;
      const { ANTHROPIC_API_KEY: _drop, ...childEnv } = process.env;
      const args = [
        opts.bin, "-p",
        "--output-format", "json",
        "--model", model,
        ...(opts.effort ? ["--effort", opts.effort] : []),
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
        // An error result still carries the envelope (and what it used): prefer its message.
        try {
          parseCliOutput(stdout);
        } catch (err) {
          if (err instanceof AiError && err.usage !== NO_USAGE) throw err;
        }
        throw new AiError(`the Claude CLI exited ${code}${why ? ` (${why})` : ""}`);
      }
      return parseCliOutput(stdout);
    },
  };
}

/**
 * The backend this machine runs: the local Claude Code CLI, on by default. `STUDIO_AI=off` turns AI off; so does a
 * missing CLI (the rule picker chooses and titles come from the sermon). The CLI is `STUDIO_CLAUDE_BIN`, else
 * `claude` on PATH, else `~/.local/bin/claude`. Under `bun test` it is off unless `STUDIO_AI=claude`, so the test
 * suite never spawns the real CLI.
 */
export async function localAiBackend(env: Record<string, string | undefined> = process.env): Promise<AiBackend | null> {
  const mode = (env.STUDIO_AI ?? "").trim().toLowerCase();
  if (["off", "none", "false", "0"].includes(mode)) return null;
  if (!mode && env.NODE_ENV === "test") return null;
  const bin = env.STUDIO_CLAUDE_BIN || Bun.which("claude") || join(homedir(), ".local", "bin", "claude");
  if (!existsSync(bin)) return null;
  const model = env.STUDIO_AI_MODEL?.trim() || DEFAULT_AI_MODEL;
  const timeout = Number(env.STUDIO_AI_TIMEOUT_SECONDS);
  return claudeCli({ bin, model, effort: aiEffort(env, model), timeoutMs: (timeout > 0 ? timeout : defaultTimeoutSeconds(model)) * 1000 });
}

/** Opus at medium effort: chose better clips than haiku on the Nov 29 service (PR #4), at about 28× the cost. */
export const DEFAULT_AI_MODEL = "opus";
export const DEFAULT_AI_EFFORT: AiEffort = "medium";

/** Opus can take minutes on a long sermon; smaller models answer well inside 180 s. */
export const defaultTimeoutSeconds = (model: string) => (model.toLowerCase().includes("opus") ? 600 : 180);

/**
 * `STUDIO_AI_EFFORT` (low, medium, high, xhigh, max). Blank: medium for the default model, else the CLI's default
 * for that model. Unknown values are logged and treated as blank.
 */
export function aiEffort(env: Record<string, string | undefined> = process.env, model = DEFAULT_AI_MODEL): AiEffort | undefined {
  const v = (env.STUDIO_AI_EFFORT ?? "").trim().toLowerCase();
  if (!v) return model === DEFAULT_AI_MODEL ? DEFAULT_AI_EFFORT : undefined;
  if (isAiEffort(v)) return v;
  console.warn(`STUDIO_AI_EFFORT=${v} is not one of ${AI_EFFORTS.join(", ")}; ignoring it.`);
  return aiEffort({}, model);
}

/** One startup line saying which AI runs the clip judge and copy, or why none does. */
export async function describeLocalAi(env: Record<string, string | undefined> = process.env): Promise<string> {
  const b = await localAiBackend(env);
  return b ? `AI: ${b.name}` : "AI: off (rule picker; set STUDIO_AI or install the Claude Code CLI)";
}

/** Why a model call failed, for a job step: the AiError's message, or a generic phrase for anything else. */
export const failureReason = (err: unknown) => (err instanceof AiError ? err.message : "it failed unexpectedly");

export const oneLine = (s: string, max: number) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};
