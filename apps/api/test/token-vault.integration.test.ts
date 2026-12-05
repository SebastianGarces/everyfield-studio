/**
 * YouTube tokens are encrypted at rest (AES-256-GCM) with a key Studio makes on first run and keeps in a 0600 file
 * outside the repository. Connections saved before encryption are sealed in place at startup and keep working.
 * The key-file and cipher checks need no database; the startup sweep skips without Postgres (STUDIO_REQUIRE_DB=1
 * makes a missing database fail).
 */
import { afterAll, describe, expect, test } from "bun:test";
import { churches, youtubeConnections } from "@studio/db";
import { createTestDatabase } from "@studio/db/testing";
import { eq } from "drizzle-orm";
import { pgTable, text, uuid } from "drizzle-orm/pg-core";
import { mkdtemp, rm } from "node:fs/promises";
import { statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { accessToken } from "../src/jobs/handlers/youtube-upload.ts";
import { GOOGLE_ENDPOINTS, type YouTubeApi } from "../src/youtube/google.ts";
import { loadTokenKey, loadTokenVault, sealPlainTokens, TokenVaultError, tokenVault } from "../src/youtube/token-vault.ts";

const dir = await mkdtemp(join(tmpdir(), "studio-token-key-"));
const tdb = await createTestDatabase();
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
  await tdb?.drop();
});

describe("AC:TOKENS-1 AC:TOKENS-2 the token key and cipher", () => {
  test("first run makes a 32-byte key in a file only this user can read; later runs read the same key", () => {
    const path = join(dir, "nested", "token.key");
    const key = loadTokenKey(path);
    expect(key.length).toBe(32);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(statSync(join(dir, "nested")).mode & 0o777).toBe(0o700);
    expect(Buffer.from(loadTokenKey(path)).equals(Buffer.from(key))).toBe(true);
  });

  test("a key file inside the repository is refused", () => {
    expect(() => loadTokenKey(resolve(import.meta.dir, "../token.key"))).toThrow(TokenVaultError);
  });

  test("a sealed token is not the token, opens back to it, and only for its own church and column", () => {
    const vault = loadTokenVault(join(dir, "token.key"));
    const token = "1//0gRefreshTokenFromGoogle-abc";
    const sealed = vault.seal(token, "church-a", "refresh_token");
    expect(sealed).toStartWith("v1:");
    expect(sealed).not.toContain(token);
    expect(vault.seal(token, "church-a", "refresh_token")).not.toBe(sealed); // a fresh IV each time
    expect(vault.open(sealed, "church-a", "refresh_token")).toBe(token);
    expect(() => vault.open(sealed, "church-b", "refresh_token")).toThrow(TokenVaultError);
    expect(() => vault.open(sealed, "church-a", "access_token")).toThrow(TokenVaultError);
    expect(() => tokenVault(new Uint8Array(32)).open(sealed, "church-a", "refresh_token")).toThrow(TokenVaultError); // another key
  });
});

describe.skipIf(!tdb)("AC:TOKENS-3 plain-text tokens from before encryption (throwaway Postgres, fake Google)", () => {
  test("startup seals them in place, twice is harmless, and the connection keeps working", async () => {
    const db = tdb!.db;
    const vault = loadTokenVault(join(dir, "token.key"));
    const refreshes: (string | null)[] = [];
    const google = Bun.serve({
      port: 0,
      fetch: async (req) => {
        refreshes.push(new URLSearchParams(await req.text()).get("refresh_token"));
        return Response.json({ access_token: "at-fresh", expires_in: 3600 });
      },
    });
    const api: YouTubeApi = { ...GOOGLE_ENDPOINTS, clientId: "c", clientSecret: "s", redirectUri: "http://localhost:3000/api/youtube/callback", tokenUrl: `${google.url}token`, vault };
    try {
      const [church] = await db.insert(churches).values({ name: "Vertical Church North (test)", slug: "vertical-north-test" }).returning();
      const churchId = church!.id;
      // A connection saved by the old code, as it sits in the database today.
      await db.insert(youtubeConnections).values({ churchId, channelId: "UC-north", channelTitle: "Vertical Church North", refreshToken: "rt-plain", accessToken: "at-plain", accessTokenExpiresAt: new Date(Date.now() + 3_600_000) });

      expect(await sealPlainTokens(db, vault)).toBe(1);
      const [row] = await db.select().from(youtubeConnections).where(eq(youtubeConnections.churchId, churchId));
      expect(row!.refreshToken).toStartWith("v1:");
      expect(row!.accessToken).toStartWith("v1:");
      expect(row!.refreshToken).not.toContain("rt-plain");
      expect(row).toMatchObject({ channelId: "UC-north", channelTitle: "Vertical Church North" });
      expect(await sealPlainTokens(db, vault)).toBe(0);
      const [again] = await db.select().from(youtubeConnections).where(eq(youtubeConnections.churchId, churchId));
      expect(again!.refreshToken).toBe(row!.refreshToken);

      // Still the same connection: the cached access token opens, and a refresh sends the original refresh token.
      expect(await accessToken(db, api, churchId)).toBe("at-plain");
      expect(await accessToken(db, api, churchId, { force: true })).toBe("at-fresh");
      expect(refreshes).toEqual(["rt-plain"]); // Google got the token itself, not the sealed form
      const [refreshed] = await db.select().from(youtubeConnections).where(eq(youtubeConnections.churchId, churchId));
      expect(refreshed!.accessToken).toStartWith("v1:");
      expect(vault.open(refreshed!.accessToken!, churchId, "access_token")).toBe("at-fresh");
      expect(vault.open(refreshed!.refreshToken, churchId, "refresh_token")).toBe("rt-plain");
    } finally {
      google.stop(true);
    }
  });
});

describe.skipIf(!tdb)("AC:TOKENS-4 a build from before encryption, started against this database (issue #25)", () => {
  // youtube_connections as a build from before #22 declares it, and what that build does when Google refuses the
  // refresh token: it deletes the connection (since #13).
  const oldConnections = pgTable("youtube_connections", { churchId: uuid("church_id").primaryKey(), refreshToken: text("refresh_token").notNull(), accessToken: text("access_token") });
  async function oldBuildRefresh(db: NonNullable<typeof tdb>["db"], churchId: string, tokenUrl: string) {
    const [conn] = await db.select().from(oldConnections).where(eq(oldConnections.churchId, churchId));
    const res = await fetch(tokenUrl, { method: "POST", body: new URLSearchParams({ refresh_token: conn!.refreshToken, grant_type: "refresh_token" }) });
    if (!res.ok) {
      await db.delete(oldConnections).where(eq(oldConnections.churchId, churchId));
      throw new Error("invalid_grant: the connection was deleted");
    }
  }

  test("it can't read the sealed tokens, so it never sends them to Google and the connection stays", async () => {
    const db = tdb!.db;
    const vault = loadTokenVault(join(dir, "token.key"));
    const sent: (string | null)[] = [];
    // Google refuses anything that isn't a real refresh token, as it does with the ciphertext.
    const google = Bun.serve({
      port: 0,
      fetch: async (req) => {
        sent.push(new URLSearchParams(await req.text()).get("refresh_token"));
        return Response.json({ error: "invalid_grant" }, { status: 400 });
      },
    });
    try {
      const [church] = await db.insert(churches).values({ name: "Vertical Church North (old build)", slug: "vertical-north-old-build" }).returning();
      const churchId = church!.id;
      await db.insert(youtubeConnections).values({
        churchId,
        channelId: "UC-north",
        channelTitle: "Vertical Church North",
        refreshToken: vault.seal("rt-1", churchId, "refresh_token"),
        accessToken: vault.seal("at-1", churchId, "access_token"),
        accessTokenExpiresAt: new Date(Date.now() + 3_600_000),
      });

      const err = await oldBuildRefresh(db, churchId, `${google.url}token`).then(() => null, (e: unknown) => e);
      expect(String((err as { cause?: unknown })?.cause ?? err)).toContain('column "refresh_token" does not exist');
      expect(sent).toEqual([]);
      const [row] = await db.select().from(youtubeConnections).where(eq(youtubeConnections.churchId, churchId));
      expect(row).toMatchObject({ channelTitle: "Vertical Church North" });
      expect(vault.open(row!.refreshToken, churchId, "refresh_token")).toBe("rt-1");
    } finally {
      google.stop(true);
    }
  });
});
