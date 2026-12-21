import { afterAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { aiUsage, churches, sermons } from "@studio/db";
import { createTestDatabase } from "@studio/db/testing";
import type { AiFeature } from "@studio/shared";
import { WORD_ALIGNMENT } from "../src/clips/align.ts";
import { wordsKey } from "../src/jobs/handlers/make-clips.ts";

const tdb = await createTestDatabase();
afterAll(async () => { await tdb?.drop(); });

const words = Array.from({ length: 100 }, (_, i) => ({
  text: i % 10 === 9 ? "end." : "example",
  startSeconds: i / 2,
  endSeconds: i / 2 + 0.4,
}));

type Launch = { leader: number; child: number; dir: string };

describe.skipIf(!tdb)("standalone AI scripts", () => {
  for (const phase of ["judge", "concurrent copy", "captions"]) {
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      test(`AC:AI-INTERRUPT ${signal} during ${phase} drains usage and removes every CLI group and directory without retry`, async () => {
        const { db, url } = tdb!;
        await db.delete(aiUsage);
        const dir = await mkdtemp(join(tmpdir(), "studio-interrupt-"));
        const bin = join(dir, "codex");
        const launches: Launch[] = [];
        const expected = phase === "concurrent copy" ? 2 : 1;
        const ready = Promise.withResolvers<void>();
        const readyPath = `/ready/${crypto.randomUUID()}`;
        // Wait for the launcher to report a live child, without guessing startup time.
        const server = Bun.serve({
          hostname: "127.0.0.1", port: 0,
          async fetch(req) {
            if (req.method === "POST" && new URL(req.url).pathname === readyPath) {
              launches.push(await req.json() as Launch);
              if (launches.length === expected) ready.resolve();
              return new Response();
            }
            const clips = [{ id: "one", editRevision: 1, startSeconds: 0, endSeconds: 50, captions: [] }];
            return Response.json({ publishing: { clips: { clips } } });
          },
        });
        let script: Bun.Subprocess | undefined;
        try {
          const api = `http://127.0.0.1:${server.port}`;
          await Bun.write(bin, `#!${process.execPath} --no-env-file
await Bun.stdin.text();
// Let the rule picker supply clips so both copy calls start together.
if (${phase === "concurrent copy"} && (await Bun.file("schema.json").text()).includes("firstSentence")) process.exit(1);
await Bun.write("answer.json", "partial answer");
const child = Bun.spawn(["sleep", "30"]);
await fetch("${api}${readyPath}", { method: "POST", body: JSON.stringify({leader: process.pid, child: child.pid, dir: process.cwd()}) });
await child.exited;
`);
          await chmod(bin, 0o755);
          const input = join(dir, "words.json");
          await Bun.write(input, JSON.stringify(words));
          let args = ["clip-judge-eval.ts", input];
          if (phase === "captions") {
            const [church] = await db.insert(churches).values({ slug: crypto.randomUUID(), name: "Example" }).returning();
            const [s] = await db.insert(sermons).values({ churchId: church!.id, title: "Example", durationSeconds: 50, editRevision: 1 }).returning();
            await Bun.write(join(dir, wordsKey(church!.id, s!.id, 1)), JSON.stringify({ words, alignment: WORD_ALIGNMENT, transcriber: "fixture" }));
            args = ["correct-captions.ts", "--dry-run", `--sermon=${s!.id}`, `--api=${api}`];
          }
          const proc = Bun.spawn([process.execPath, "--no-env-file", ...args], {
            cwd: join(import.meta.dir, "../scripts"),
            env: { PATH: process.env.PATH, TMPDIR: dir, MEDIA_DIR: dir, DATABASE_URL: url, STUDIO_AI: "codex", STUDIO_CODEX_BIN: bin },
            stdout: "ignore", stderr: "pipe",
          });
          script = proc;
          const errors = new Response(proc.stderr).text();
          const early = await Promise.race([ready.promise, script.exited]);
          if (early !== undefined) throw new Error(`script exited ${early} before interruption: ${await errors}`);
          script.kill(signal);
          expect(await script.exited).toBe(signal === "SIGINT" ? 130 : 143);
          expect(script.signalCode).toBeNull();
          expect(await errors).toContain(`Interrupted by ${signal}`);
          expect(launches).toHaveLength(expected);
          for (const { leader, child, dir } of launches) {
            expect(() => process.kill(-leader, 0)).toThrow(/ESRCH/);
            expect(() => process.kill(child, 0)).toThrow(/ESRCH/);
            expect(existsSync(dir)).toBe(false);
          }
          const rows = await db.select().from(aiUsage);
          const features: AiFeature[] = phase === "judge" ? ["clip_judge"] : phase === "captions" ? ["publishing_copy"] : ["clip_judge", "publishing_copy", "youtube_copy"];
          expect(rows.map((r) => r.feature).sort()).toEqual(features);
          expect(rows.every((r) => !r.ok)).toBe(true);
        } finally {
          if (script && script.exitCode === null) script.kill("SIGKILL");
          for (const { leader } of launches) {
            try { process.kill(-leader, "SIGKILL"); } catch {}
          }
          server.stop(true);
          await rm(dir, { recursive: true, force: true });
        }
      }, 15_000);
    }
  }
});
