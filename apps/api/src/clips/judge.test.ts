import { describe, expect, test } from "bun:test";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { NewAiUsage } from "@studio/db";
import { metered } from "../ai/metered.ts";
import { type ClaudeCliOptions, claudeCli } from "../ai/model.ts";
import { chooseClips, type ClipJudge, clipJudge, type JudgeRequest, type JudgeSentence } from "./judge.ts";
import { toSentences, type Word } from "./pick.ts";

/** The CLI judge as the worker builds it: through `metered()`, its usage rows collected here. */
const recorded: NewAiUsage[] = [];
const cliJudge = (opts: ClaudeCliOptions) =>
  clipJudge(
    metered(claudeCli(opts), async (row) => {
      recorded.push(row);
    }, { sermonId: null }),
  );

/** Words at 2.5 a second; 0.6 s of silence after each sentence. Each sentence here lasts ~4.6 s. */
function speak(sentences: string[]): Word[] {
  const out: Word[] = [];
  let t = 0;
  for (const s of sentences) {
    for (const w of s.split(" ")) {
      out.push({ startSeconds: t, endSeconds: t + 0.3, text: w });
      t += 0.4;
    }
    t += 0.6;
  }
  return out;
}

const sermon = speak(
  Array.from({ length: 60 }, (_, i) =>
    i === 20 ? "The word came to Micah, the more shite, in those days." : `This is sentence number ${i} of the sermon today.`,
  ),
);

/** A clip answer: sentences [first, last] with fixed scores. */
const clip = (firstSentence: number, lastSentence: number, title = `Title ${firstSentence}`) => ({
  firstSentence,
  lastSentence,
  standalone: 4,
  punch: 5,
  hook: 4,
  ending: 4,
  noDanglingReferences: 5,
  reason: `Reason for ${firstSentence}.\nSecond line.`,
  title: `"${title}" #sermon`,
});

/** A judge that gives the scripted answers in order and records what it was asked. */
function scripted(...answers: (unknown | Error)[]): ClipJudge & { asked: JudgeRequest[] } {
  const asked: JudgeRequest[] = [];
  return {
    name: "scripted judge",
    asked,
    async judge(req) {
      asked.push(req);
      const a = answers[asked.length - 1];
      if (a instanceof Error) throw a;
      return a;
    },
  };
}

const span = (s: JudgeSentence[], i: number, j: number) => s[j]!.endSeconds - s[i]!.startSeconds;

describe("AI clip judge", () => {
  test("the judge's clips are checked, it is retried once with the exact problems, and its fixed answer is used", async () => {
    // ~8 sentences ≈ 42 s. First answer: one too short, one overlapping, one with the misheard swear word.
    const judge = scripted(
      { clips: [clip(0, 7), clip(5, 12), clip(14, 15), clip(18, 25)] },
      { clips: [clip(0, 7), clip(9, 16), clip(26, 33), clip(40, 47)] },
    );
    const got = await chooseClips(sermon, judge);

    expect(judge.asked).toHaveLength(2);
    const problems = judge.asked[1]!.retry!.problems;
    expect(problems).toEqual([
      expect.stringMatching(/^Clip \[5\]-\[12\] overlaps the clip "Title 0"/),
      expect.stringMatching(/^Clip \[14\]-\[15\] is \d+ s long; it must be 30-180 s\./),
      expect.stringMatching(/^Clip \[18\]-\[25\] contains a word that would show as profanity/),
      "Only 1 valid clips; choose at least 3.",
    ]);
    // The transcript the judge reads is compact numbered, timed sentences.
    expect(judge.asked[0]!.sentences[3]!.text).toBe("This is sentence number 3 of the sermon today.");

    expect(got).toMatchObject({ by: "judge", attempts: 2, note: "chosen by AI judge, scripted judge on its second try" });
    expect(got.picks.map((p) => p.title)).toEqual(["Title 0", "Title 9", "Title 26", "Title 40"]);
    expect(got.picks[0]!.why).toBe("Reason for 0. Second line.");
    expect(got.picks[0]!.judgment?.total).toBe(22);
    const s = judge.asked[0]!.sentences;
    const runs: [number, number][] = [[0, 7], [9, 16], [26, 33], [40, 47]];
    for (const [k, [i, j]] of runs.entries()) {
      const p = got.picks[k]!;
      // On sentence edges with the full 0.4 s pad (the 0.6 s pauses leave room), 30 s–3:00, captions start on the first sentence.
      expect(p.startSeconds).toBeCloseTo(Math.max(0, s[i]!.startSeconds - 0.4), 3);
      expect(p.endSeconds).toBeGreaterThan(s[j]!.endSeconds);
      expect(p.endSeconds).toBeLessThan(s[j + 1]!.startSeconds);
      expect(p.endSeconds - p.startSeconds).toBeGreaterThanOrEqual(30);
      expect(p.endSeconds - p.startSeconds).toBeLessThanOrEqual(180);
      expect(span(s, i, j)).toBeGreaterThan(30);
      expect(p.words[0]!.text).toBe("This");
    }
  });

  test("BUG-#40 AC:CLIPS-7 a long idea is kept whole, and a clip the judge ends mid-sentence is carried on to the full stop", async () => {
    // "A Pastor Confesses His Idols" (Take God Seriously, Dec 6) stopped at 57 s, before its point. Here each
    // thought is a sentence whisper broke at a 1 s breath: [k] "…the church I love" and [k+1] "is not my savior."
    const words: Word[] = [];
    let t = 0;
    const say = (text: string, gapAfter: number) => {
      for (const w of text.split(" ")) {
        words.push({ startSeconds: t, endSeconds: t + 0.3, text: w });
        t += 0.4;
      }
      t += gapAfter - 0.1;
    };
    for (let i = 0; i < 40; i++) {
      say(`Thought ${i} begins here and the church I love`, 1.1);
      say("is not my savior at all.", 0.6);
    }
    const sentences = toSentences(words);
    expect(sentences[0]!.text).toBe("Thought 0 begins here and the church I love");
    // [0]-[31] is ~113 s; [34]-[42] ends on a fragment; [47]-[55] starts on one.
    const judge = scripted({ clips: [clip(0, 31), clip(34, 42), clip(47, 55)] });
    const got = await chooseClips(words, judge);
    expect(got.problems).toEqual([]);
    expect(got.by).toBe("judge");
    const [long, carried, backed] = got.picks;
    expect(long!.endSeconds - long!.startSeconds).toBeGreaterThan(90);
    expect(long!.endSeconds - long!.startSeconds).toBeLessThanOrEqual(180);
    expect(carried!.words.at(-1)!.text).toBe("all.");
    expect(carried!.endSeconds).toBeGreaterThan(sentences[43]!.endSeconds);
    expect(backed!.words[0]!.text).toBe("Thought");
    for (const p of got.picks) expect(p.words.at(-1)!.text).toMatch(/[.!?]$/);
  });

  test("falls back to the rule picks and says 'AI judge unavailable' when the judge fails, answers badly twice, or is missing", async () => {
    const rules = await chooseClips(sermon, null);
    expect(rules).toMatchObject({ by: "rules", note: null, attempts: 0 });
    expect(rules.picks.length).toBeGreaterThanOrEqual(3);

    const cases: [ClipJudge, RegExp][] = [
      [scripted(new Error("boom")), /^AI judge unavailable \(it failed unexpectedly\), so the rules picked$/],
      [scripted({ clips: "nope" }, { clips: [clip(0, 7)] }), /^AI judge unavailable \(Only 1 valid clips; choose at least 3\.\)/],
      [scripted({ clips: [clip(0, 99)] }, { clips: [clip(0, 99)] }), /^AI judge unavailable \(Clip \[0\]-\[99\] uses a sentence id that does not exist/],
      [cliJudge({ bin: "/nonexistent/claude" }), /^AI judge unavailable \(the Claude Code CLI is not installed\)/],
    ];
    for (const [judge, note] of cases) {
      const got = await chooseClips(sermon, judge);
      expect(got.by).toBe("rules");
      expect(got.note).toMatch(note);
      expect(got.picks.map((p) => [p.startSeconds, p.title])).toEqual(rules.picks.map((p) => [p.startSeconds, p.title]));
    }
  });

  test("a worker shutdown during judging hands the job back instead of falling back", async () => {
    const ac = new AbortController();
    const judge: ClipJudge = {
      name: "slow",
      async judge(_req, { signal } = {}) {
        ac.abort();
        signal?.throwIfAborted();
        return { clips: [] };
      },
    };
    expect(chooseClips(sermon, judge, { signal: ac.signal })).rejects.toThrow();
  });

  test("the Claude CLI judge runs claude -p with a JSON schema and no tools, parses its result, and times out", async () => {
    const dir = await mkdtemp(join(tmpdir(), "judge-cli-"));
    try {
      // A stand-in for `claude`: records its arguments and stdin, prints the CLI's JSON envelope.
      const answer = JSON.stringify({ clips: [clip(0, 7), clip(9, 16), clip(26, 33)] });
      const bin = join(dir, "claude");
      await Bun.write(
        join(dir, "out.json"),
        JSON.stringify({
          type: "result",
          subtype: "success",
          is_error: false,
          result: "",
          structured_output: JSON.parse(answer),
          total_cost_usd: 0.0042,
          modelUsage: { "claude-haiku-5-5": { inputTokens: 30, outputTokens: 400, cacheReadInputTokens: 0, cacheCreationInputTokens: 2000, costUSD: 0.0042 } },
        }),
      );
      await Bun.write(
        bin,
        `#!/bin/sh\nprintf '%s\\n' "$@" > "${dir}/args"\ncat > "${dir}/stdin"\n` +
          `[ -n "$ANTHROPIC_API_KEY" ] && echo leaked > "${dir}/key"\ncat "${dir}/out.json"\n`,
      );
      await chmod(bin, 0o755);
      process.env.ANTHROPIC_API_KEY = "sk-test-not-real";
      const got = await chooseClips(sermon, cliJudge({ bin, model: "haiku" }));
      delete process.env.ANTHROPIC_API_KEY;
      expect(got).toMatchObject({ by: "judge", attempts: 1 });
      expect(got.picks).toHaveLength(3);
      const args = (await Bun.file(join(dir, "args")).text()).split("\n");
      expect(args.slice(0, 7)).toEqual(["-p", "--output-format", "json", "--model", "haiku", "--tools", ""]);
      expect(args).toContain("--json-schema");
      expect(await Bun.file(join(dir, "stdin")).text()).toContain("\n[3] 12.6-16.1 This is sentence number 3 of the sermon today.\n");
      // Never bills the API: the key is not passed on, so the CLI uses the signed-in subscription.
      expect(await Bun.file(join(dir, "key")).exists()).toBe(false);
      // What the CLI reported is what gets recorded.
      expect(recorded.at(-1)).toMatchObject({ feature: "clip_judge", sermonId: null, model: "claude-haiku-5-5", inputTokens: 30, outputTokens: 400, cacheCreationTokens: 2000, costUsd: 0.0042, ok: true });

      // The CLI's error result and a hung CLI both fall back.
      await Bun.write(bin, `#!/bin/sh\ncat > /dev/null\necho '{"type":"result","subtype":"error_max_turns","is_error":true,"result":"nope"}'\n`);
      expect((await chooseClips(sermon, cliJudge({ bin }))).note).toMatch(/^AI judge unavailable \(the Claude CLI reported an error \(error_max_turns: nope\)\)/);
      // A failed call is recorded too, with the usage its error result reported.
      expect(recorded.at(-1)).toMatchObject({ feature: "clip_judge", ok: false, costUsd: null });
      expect(recorded.at(-1)!.error).toContain("error_max_turns");
      await Bun.write(bin, `#!/bin/sh\nsleep 30\n`);
      expect((await chooseClips(sermon, cliJudge({ bin, timeoutMs: 300 }))).note).toMatch(/^AI judge unavailable \(timed out after 0 s\)/);
    } finally {
      delete process.env.ANTHROPIC_API_KEY;
      await rm(dir, { recursive: true, force: true });
    }
  });
});
