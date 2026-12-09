/**
 * Download Remotion's Chrome (chrome-headless-shell) ahead of time, so the first caption render doesn't. Run once,
 * online, before restarting the app on a new version:
 *
 *   bun run --filter '@studio/api' remotion:browser
 *
 * Remotion keeps the browser under the nearest package.json above the working directory, and the worker runs from
 * `apps/api`, so this script moves there first: it always fills `apps/api/node_modules/.remotion`, the folder the
 * worker reads, wherever it is started from. Safe to run again: a browser already there is kept.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { ensureCaptionBrowser } from "../src/clips/remotion-captions.ts";

const apiDir = join(import.meta.dir, "..");
process.chdir(apiDir);
const folder = join(apiDir, "node_modules", ".remotion", "chrome-headless-shell");
console.log(`remotion browser: checking ${folder}`);
try {
  await ensureCaptionBrowser();
} catch (err) {
  console.error(`remotion browser: download failed (${err instanceof Error ? err.message : String(err)})`);
  process.exit(1);
}
if (!existsSync(folder)) {
  console.error(`remotion browser: expected ${folder} after the download, but it isn't there`);
  process.exit(1);
}
console.log(`remotion browser: ok (${folder})`);
