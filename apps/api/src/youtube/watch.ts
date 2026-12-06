import { type Db, youtubeConnections } from "@studio/db";
import { accessToken } from "../jobs/handlers/youtube-upload.ts";
import { GoogleError, type YouTubeApi } from "./google.ts";

/** How often app use asks Google whether the stored connections still work. */
export const WATCH_INTERVAL_MS = 10 * 60_000;
/** A page that waits for the check waits at most this long; the check itself carries on. */
const WAIT_MS = 4000;

export interface YouTubeWatch {
  /**
   * Ask Google whether each stored connection still works, at most once per `WATCH_INTERVAL_MS` (calls in between
   * share the last check). A connection Google refuses is deleted and marked `revoked`
   * (`forgetRevokedConnection`). Never throws: offline, or a token key that changed, leaves the connection as is.
   */
  check(): Promise<void>;
  /** The same, waiting at most a few seconds: for the pages that show the connection. */
  checkBriefly(): Promise<void>;
}

/**
 * Notices a revoked YouTube connection on the next use of the app (issue #17), not only when a post fails.
 * Renewing the access token is the only way to ask with the upload scope alone; a cached access token can't be
 * trusted for this, because Studio only learns it was revoked by using it.
 */
export function youtubeWatch(db: Db, api: YouTubeApi | null, now: () => number = Date.now): YouTubeWatch {
  let last: { at: number; run: Promise<void> } | null = null;
  const run = async () => {
    const rows = await db.select({ churchId: youtubeConnections.churchId }).from(youtubeConnections);
    for (const { churchId } of rows) {
      try {
        await accessToken(db, api!, churchId, { force: true, signal: AbortSignal.timeout(15_000) });
      } catch (err) {
        if (!(err instanceof GoogleError && err.reason === "invalid_grant")) console.error("youtube watch: couldn't check the connection", err);
      }
    }
  };
  const check = () => {
    if (!api) return Promise.resolve();
    if (!last || now() - last.at >= WATCH_INTERVAL_MS) last = { at: now(), run: run().catch((err) => console.error("youtube watch", err)) };
    return last.run;
  };
  return {
    check,
    checkBriefly: () => Promise.race([check(), new Promise<void>((r) => setTimeout(r, WAIT_MS))]),
  };
}
