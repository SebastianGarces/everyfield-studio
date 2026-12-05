/**
 * When Google no longer accepts a church's YouTube connection (access removed in the Google account, or expired),
 * Studio deletes what it kept from Google: the tokens and the channel's id and name. The privacy policy says so.
 * Skips without Postgres; STUDIO_REQUIRE_DB=1 makes a missing database fail.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { churches, youtubeConnections } from "@studio/db";
import { createTestDatabase } from "@studio/db/testing";
import { eq } from "drizzle-orm";
import { accessToken } from "../src/jobs/handlers/youtube-upload.ts";
import { randomBytes } from "node:crypto";
import { tokenVault } from "../src/youtube/token-vault.ts";
import { GOOGLE_ENDPOINTS, GoogleError, type YouTubeApi } from "../src/youtube/google.ts";

const tdb = await createTestDatabase();
/** Google's token endpoint once access was removed at https://security.google.com/settings/security/permissions. */
const google = Bun.serve({ port: 0, fetch: () => Response.json({ error: "invalid_grant", error_description: "Token has been expired or revoked." }, { status: 400 }) });
afterAll(async () => {
  google.stop(true);
  await tdb?.drop();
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
});
