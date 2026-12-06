import { churchSettings, type Db, youtubeConnections } from "@studio/db";
import type { YouTubeConnectProblem } from "@studio/shared";
import { eq } from "drizzle-orm";

/** Record why the church isn't connected to YouTube (or clear it with null), creating the settings row if needed. */
export async function setConnectProblem(db: Db, churchId: string, problem: YouTubeConnectProblem | null): Promise<void> {
  const values = { youtubeConnectProblem: problem, youtubeConnectProblemAt: problem ? new Date() : null };
  await db.insert(churchSettings).values({ churchId, ...values }).onConflictDoUpdate({ target: churchSettings.churchId, set: values });
}

/**
 * Google no longer accepts the connection: access was removed in the Google account, or (Testing mode) it turned
 * 7 days old. Delete what Studio kept from Google (tokens, email, channel), as the privacy policy says, and keep
 * why, so Connections and the publish view say to reconnect instead of a plain Connect YouTube.
 */
export async function forgetRevokedConnection(db: Db, churchId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const gone = await tx.delete(youtubeConnections).where(eq(youtubeConnections.churchId, churchId)).returning({ churchId: youtubeConnections.churchId });
    if (gone.length) await setConnectProblem(tx as unknown as Db, churchId, "revoked");
  });
}
