/**
 * When Google no longer accepts a church's YouTube connection (access removed in the Google account, or expired),
 * Studio deletes what it kept from Google: the tokens and the channel's id and name. The privacy policy says so.
 * Skips without Postgres; STUDIO_REQUIRE_DB=1 makes a missing database fail.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { churches, churchSettings, clips, sermons, youtubeConnections } from "@studio/db";
import type { ConnectionsResponse } from "@studio/shared";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app.ts";
import { createLocalStorage } from "../src/media/storage.ts";
import { createTestDatabase } from "@studio/db/testing";
import { eq } from "drizzle-orm";
import { accessToken } from "../src/jobs/handlers/youtube-upload.ts";
import { randomBytes } from "node:crypto";
import { tokenVault } from "../src/youtube/token-vault.ts";
import { GOOGLE_ENDPOINTS, GoogleError, type YouTubeApi } from "../src/youtube/google.ts";

const tdb = await createTestDatabase();
/** Google's token endpoint once access was removed at https://security.google.com/settings/security/permissions. */
const googleCalls: string[] = [];
const google = Bun.serve({
  port: 0,
  fetch: (req) => {
    googleCalls.push(new URL(req.url).pathname);
    return Response.json({ error: "invalid_grant", error_description: "Token has been expired or revoked." }, { status: 400 });
  },
});
const mediaDir = await mkdtemp(join(tmpdir(), "studio-revoke-"));
afterAll(async () => {
  google.stop(true);
  await tdb?.drop();
  await rm(mediaDir, { recursive: true, force: true });
});
const api: YouTubeApi = { ...GOOGLE_ENDPOINTS, clientId: "c", clientSecret: "s", redirectUri: "http://localhost:3000/api/youtube/callback", tokenUrl: `${google.url}token`, vault: tokenVault(randomBytes(32)) };

describe.skipIf(!tdb)("revoked YouTube access (throwaway Postgres, fake Google)", () => {
  test("AC:PUB-6 a refresh Google refuses deletes the stored tokens and channel, and says to reconnect", async () => {
    const db = tdb!.db;
    const [church] = await db.insert(churches).values({ name: "Revoke Test Church", slug: "revoke-test" }).returning();
    await db.insert(youtubeConnections).values({ churchId: church!.id, channelId: "UC-x", channelTitle: "Test channel", refreshToken: "rt-revoked", accessToken: "at-old", accessTokenExpiresAt: new Date(0) });

    const err = await accessToken(db, api, church!.id).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GoogleError);
    expect((err as GoogleError).reason).toBe("invalid_grant");
    expect(await db.select().from(youtubeConnections).where(eq(youtubeConnections.churchId, church!.id))).toEqual([]);
  });

  test("AC:PUB-6 BUG-#17 the next use of the app notices access removed in Google, before any post: Connections says to reconnect", async () => {
    const db = tdb!.db;
    const [church] = await db.insert(churches).values({ name: "Revoked Quietly Church", slug: "revoked-quietly" }).returning();
    const churchId = church!.id;
    // Connected an hour ago and never posted since: the cached access token still looks good for 50 minutes.
    await db.insert(youtubeConnections).values({
      churchId,
      googleEmail: "media@revoked.example",
      refreshToken: api.vault.seal("rt-revoked", churchId, "refresh_token"),
      accessToken: api.vault.seal("at-cached", churchId, "access_token"),
      accessTokenExpiresAt: new Date(Date.now() + 50 * 60_000),
    });
    googleCalls.length = 0;
    const app = createApp({ db, storage: createLocalStorage(join(mediaDir, "media"), "http://localhost:3301"), publicBaseUrl: "http://localhost:3301", version: "test", youtube: api });

    const res = await app(new Request(`http://localhost:3301/api/churches/${churchId}/connections`));
    expect(((await res.json()) as ConnectionsResponse).youtube).toEqual({ status: "not_connected", problem: "revoked" });
    // What Studio kept from Google is gone; only the token endpoint was asked, nothing was posted.
    expect(await db.select().from(youtubeConnections).where(eq(youtubeConnections.churchId, churchId))).toEqual([]);
    expect(googleCalls).toEqual(["/token"]);

    // Reconnecting clears it (the callback sets the problem back to null); disconnecting does too.
    await app(new Request(`http://localhost:3301/api/churches/${churchId}/youtube`, { method: "DELETE" }));
    const [settings] = await db.select().from(churchSettings).where(eq(churchSettings.churchId, churchId));
    expect(settings?.youtubeConnectProblem ?? null).toBeNull();
  });

  test("a check that can't reach Google keeps the connection", async () => {
    const db = tdb!.db;
    const [church] = await db.insert(churches).values({ name: "Offline Church", slug: "offline-church" }).returning();
    const churchId = church!.id;
    const offline: YouTubeApi = { ...api, tokenUrl: "http://127.0.0.1:9/token" };
    await db.insert(youtubeConnections).values({ churchId, refreshToken: offline.vault.seal("rt-ok", churchId, "refresh_token"), accessToken: null, accessTokenExpiresAt: null });
    const app = createApp({ db, storage: createLocalStorage(join(mediaDir, "media2"), "http://localhost:3301"), publicBaseUrl: "http://localhost:3301", version: "test", youtube: offline });

    const res = await app(new Request(`http://localhost:3301/api/churches/${churchId}/connections`));
    expect(((await res.json()) as ConnectionsResponse).youtube.status).toBe("connected");
    expect(await db.select().from(youtubeConnections).where(eq(youtubeConnections.churchId, churchId))).toHaveLength(1);
  });

  test("AC:PUB-6 the channel name and ID each post remembers go with the connection: on access removed and on Disconnect", async () => {
    const db = tdb!.db;
    const posted = async (slug: string) => {
      const [church] = await db.insert(churches).values({ name: slug, slug }).returning();
      const churchId = church!.id;
      await db.insert(youtubeConnections).values({ churchId, channelId: "UC-x", channelTitle: "Channel X", refreshToken: api.vault.seal("rt", churchId, "refresh_token") });
      const [sermon] = await db.insert(sermons).values({ churchId, title: "Posted", youtubeVideoId: "vid-1", youtubeChannelId: "UC-x", youtubeChannelTitle: "Channel X" }).returning();
      await db.insert(clips).values({ sermonId: sermon!.id, editRevision: 1, title: "Clip", startSeconds: 0, endSeconds: 30, youtubeVideoId: "vid-2", youtubeChannelId: "UC-x", youtubeChannelTitle: "Channel X" });
      return { churchId, sermonId: sermon!.id };
    };
    const channels = async (sermonId: string) => [
      ...(await db.select({ id: sermons.youtubeChannelId, title: sermons.youtubeChannelTitle, video: sermons.youtubeVideoId }).from(sermons).where(eq(sermons.id, sermonId))),
      ...(await db.select({ id: clips.youtubeChannelId, title: clips.youtubeChannelTitle, video: clips.youtubeVideoId }).from(clips).where(eq(clips.sermonId, sermonId))),
    ];
    const app = createApp({ db, storage: createLocalStorage(join(mediaDir, "media3"), "http://localhost:3301"), publicBaseUrl: "http://localhost:3301", version: "test", youtube: api });

    // Access removed in Google: the next use of the app notices (Google answers invalid_grant).
    const revoked = await posted("channel-revoked");
    await app(new Request(`http://localhost:3301/api/churches/${revoked.churchId}/connections`));
    expect(await channels(revoked.sermonId)).toEqual([{ id: null, title: null, video: "vid-1" }, { id: null, title: null, video: "vid-2" }]);

    const disconnected = await posted("channel-disconnected");
    expect((await app(new Request(`http://localhost:3301/api/churches/${disconnected.churchId}/youtube`, { method: "DELETE" }))).status).toBe(204);
    expect(await channels(disconnected.sermonId)).toEqual([{ id: null, title: null, video: "vid-1" }, { id: null, title: null, video: "vid-2" }]);
  });
});
