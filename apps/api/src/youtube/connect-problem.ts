import { churchSettings, clips, type Db, sermons, youtubeConnections } from "@studio/db";
import type { YouTubeConnectProblem } from "@studio/shared";
import { eq, inArray } from "drizzle-orm";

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
    if (!gone.length) return;
    await forgetPostedChannels(tx as unknown as Db, churchId);
    await setConnectProblem(tx as unknown as Db, churchId, "revoked");
  });
}

/**
 * The channel name and ID each posted sermon and clip remembers come from YouTube too: the privacy policy says they
 * go when the connection goes (Disconnect, or access removed in Google). The videos stay, shown as "on YouTube".
 */
export async function forgetPostedChannels(db: Db, churchId: string): Promise<void> {
  const none = { youtubeChannelId: null, youtubeChannelTitle: null };
  await db.update(sermons).set(none).where(eq(sermons.churchId, churchId));
  await db.update(clips).set(none).where(inArray(clips.sermonId, db.select({ id: sermons.id }).from(sermons).where(eq(sermons.churchId, churchId))));
}
