/**
 * Re-cut a sermon's existing clips with the current padding, keeping the same picks (no AI call): align the
 * cached words to the audio (once), then give each clip the padded window around the same first and last word
 * and save it through the trim editor's Save (`PUT /api/clips/:id/window`), which rebuilds captions and renders
 * again. Run from apps/api with the app running:
 *
 *   bun scripts/repad-clips.ts --sermon=<id> [--api=http://localhost:3001] [--dry-run]
 */
import { createDb, sermons } from "@studio/db";
import { padAfter, padBefore, START_SLACK_SECONDS, trimBounds, type Word } from "@studio/shared";
import { eq } from "drizzle-orm";
import { env } from "../src/env.ts";
import { clipWords, wordsKey } from "../src/jobs/handlers/make-clips.ts";
import { createLocalStorage } from "../src/media/storage.ts";

const args = process.argv.slice(2);
const flag = (name: string) => args.find((a) => a.startsWith(`--${name}=`))?.split("=").slice(1).join("=");
const sermonId = flag("sermon");
const api = flag("api") ?? "http://localhost:3001";
if (!sermonId) throw new Error("usage: bun scripts/repad-clips.ts --sermon=<id> [--dry-run]");

const { db, close } = createDb(undefined, { max: 1 });
const storage = createLocalStorage(env.mediaDir, "");
try {
  const [s] = await db.select().from(sermons).where(eq(sermons.id, sermonId));
  if (!s?.durationSeconds) throw new Error("sermon not found or not edited");
  const key = wordsKey(s.churchId, s.id, s.editRevision);
  // The cached words as the clips were cut from them; alignment keeps the same words in the same order.
  const before = (await storage.exists(key)) ? ((await storage.file(key).json()) as { words: Word[] }).words.filter((w) => w.text.trim()) : null;
  if (!before) throw new Error("no cached words for this edit: run Make clips first");
  const { words } = await clipWords(storage, s, s.editRevision);
  const spoken = words.filter((w) => w.text.trim());
  if (spoken.length !== before.length) throw new Error("aligned words don't match the cached ones");
  const bounds = trimBounds(s.durationSeconds, s.editReport?.openingClipSeconds ?? null, s.editReport?.closingClipSeconds ?? null);
  const detail = await (await fetch(`${api}/api/sermons/${s.id}`)).json();
  const report = [];
  for (const c of detail.publishing.clips.clips) {
    const i = before.findIndex((w) => w.startSeconds >= c.startSeconds - START_SLACK_SECONDS);
    let j = i;
    while (before[j + 1] && before[j + 1]!.startSeconds < c.endSeconds) j++;
    const [prev, first, last, next] = [spoken[i - 1] ?? null, spoken[i]!, spoken[j]!, spoken[j + 1] ?? null];
    const startSeconds = padBefore(first.startSeconds, prev?.endSeconds ?? null, bounds.minSeconds);
    const endSeconds = padAfter(last.endSeconds, next?.startSeconds ?? null, bounds.maxSeconds);
    const row = {
      clipId: c.id, title: c.title, old: [c.startSeconds, c.endSeconds], new: [startSeconds, endSeconds],
      padStart: round(first.startSeconds - startSeconds), padEnd: round(endSeconds - last.endSeconds),
      prev, first, last, next, saved: null as number | null, error: null as string | null,
    };
    if (!args.includes("--dry-run")) {
      const res = await fetch(`${api}/api/clips/${c.id}/window`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ captionRevision: c.captionRevision, startSeconds, endSeconds }),
      });
      row.saved = res.status;
      if (!res.ok) row.error = ((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? null;
    }
    report.push(row);
  }
  console.log(JSON.stringify({ sermonId: s.id, bounds, clips: report }, null, 2));
} finally {
  await close();
}

function round(n: number) {
  return Math.round(n * 1000) / 1000;
}
