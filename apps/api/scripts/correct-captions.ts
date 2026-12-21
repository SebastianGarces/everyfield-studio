/**
 * Fix misheard caption words on a sermon's existing clips, the way Make clips now does for new ones: ask the
 * publishing-copy call once (recorded in ai_usage like any call), keep only its accepted caption corrections
 * (titles and post captions stay as they are), correct the cached words (whisper's word stays in `heard`), and save
 * each changed clip through the caption editor's Save (`PUT /api/clips/:id/captions`), which renders it again.
 * A line the pastor already edited is left alone. Run from apps/api with the app running:
 *
 *   bun scripts/correct-captions.ts --sermon=<id> [--api=http://localhost:3001] [--dry-run]
 *
 * --dry-run still asks the model (and records its cost) but writes nothing.
 */
import { churches, sermons } from "@studio/db";
import { captionLines } from "@studio/shared";
import { eq } from "drizzle-orm";
import { writeClipCopy } from "../src/ai/copy.ts";
import { dbUsageSink, metered } from "../src/ai/metered.ts";
import { localAiBackend } from "../src/ai/model.ts";
import { toSentences, usableWords } from "../src/clips/pick.ts";
import { env } from "../src/env.ts";
import { clipWords, correctWords, wordsKey } from "../src/jobs/handlers/make-clips.ts";
import { createLocalStorage } from "../src/media/storage.ts";
import { runAiScript } from "./run-ai-script.ts";

const args = process.argv.slice(2);
const flag = (name: string) => args.find((a) => a.startsWith(`--${name}=`))?.split("=").slice(1).join("=");
const sermonId = flag("sermon");
const api = flag("api") ?? "http://localhost:3001";
const dryRun = args.includes("--dry-run");
if (!sermonId) throw new Error("usage: bun scripts/correct-captions.ts --sermon=<id> [--dry-run]");

const storage = createLocalStorage(env.mediaDir, "");
await runAiScript(async (db, signal) => {
  const [s] = await db.select().from(sermons).where(eq(sermons.id, sermonId));
  if (!s?.durationSeconds) throw new Error("sermon not found or not edited");
  if (!(await storage.exists(wordsKey(s.churchId, s.id, s.editRevision)))) throw new Error("no cached words for this edit: run Make clips first");
  const cached = await clipWords(storage, s, s.editRevision, { dryRun, signal });
  const backend = await localAiBackend();
  if (!backend) throw new Error("AI is off or the selected AI CLI is missing");
  const model = metered(backend, dbUsageSink(db), { sermonId: s.id });
  const [church] = await db.select({ name: churches.name }).from(churches).where(eq(churches.id, s.churchId));
  const detail = await (await fetch(`${api}/api/sermons/${s.id}`, { signal })).json();
  const clips = (detail.publishing.clips.clips as { id: string; editRevision: number; startSeconds: number; endSeconds: number; captionRevision: number; captions: { text: string }[]; title: string }[]).filter(
    (c) => c.editRevision === s.editRevision,
  );
  const inClip = (c: { startSeconds: number; endSeconds: number }) => cached.words.filter((w) => w.startSeconds >= c.startSeconds - 0.25 && w.startSeconds < c.endSeconds);
  const copy = await writeClipCopy(
    {
      sentences: toSentences(usableWords(cached.words)),
      sermon: { title: s.title, preacher: s.preacher, preachedOn: s.preachedOn, churchName: church?.name ?? "" },
      clips: clips.map((c, i) => ({ id: `clip${i + 1}`, startSeconds: c.startSeconds, endSeconds: c.endSeconds, text: inClip(c).map((w) => w.text).join(" ") })),
    },
    model,
    { signal },
  );
  signal.throwIfAborted();
  if (!copy.copy) throw new Error(copy.note);
  const fixes = clips.map((c, i) => ({ startSeconds: c.startSeconds, endSeconds: c.endSeconds, corrections: copy.copy!.clips.get(`clip${i + 1}`)?.corrections ?? [] }));
  const { words, changed } = await correctWords(storage, s, s.editRevision, cached, fixes, { dryRun });
  const report = [];
  for (const [i, c] of clips.entries()) {
    signal.throwIfAborted();
    const before = captionLines(cached.words, c.startSeconds, c.endSeconds);
    const after = captionLines(words, c.startSeconds, c.endSeconds);
    const row = { clip: i + 1, title: c.title, corrections: fixes[i]!.corrections, lines: [] as { from: string; to: string }[], saved: null as number | null, note: null as string | null };
    if (before.length !== after.length || before.length !== c.captions.length) row.note = "caption lines don't line up; left alone";
    else {
      const texts = c.captions.map((l, k) => (l.text === before[k]!.text && after[k]!.text !== before[k]!.text ? after[k]!.text : l.text));
      row.lines = texts.flatMap((t, k) => (t !== c.captions[k]!.text ? [{ from: c.captions[k]!.text, to: t }] : []));
      if (row.lines.length && !dryRun) {
        const res = await fetch(`${api}/api/clips/${c.id}/captions`, { signal, method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ captionRevision: c.captionRevision, texts }) });
        row.saved = res.status;
      }
    }
    report.push(row);
  }
  console.log(JSON.stringify({ note: copy.note, changedWords: changed, refused: copy.copy.refusedCorrections, clips: report }, null, 2));
});
