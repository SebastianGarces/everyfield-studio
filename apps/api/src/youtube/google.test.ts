import { afterAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { tokenVault } from "./token-vault.ts";
import { GoogleError, PRODUCTION_REDIRECT_URI, refreshAccessToken, startUpload, YOUTUBE_RECONNECT_MESSAGE, youtubeRedirectUri, type YouTubeApi } from "./google.ts";

/** Google's token endpoint after a refresh token was revoked or (Testing mode) turned 7 days old. */
const server = Bun.serve({ port: 0, fetch: () => Response.json({ error: "invalid_grant", error_description: "Token has been expired or revoked." }, { status: 400 }) });
afterAll(() => server.stop(true));
const api: YouTubeApi = {
  clientId: "c",
  clientSecret: "s",
  redirectUri: "http://localhost:3000/api/youtube/callback",
  authUrl: `${server.url}auth`,
  tokenUrl: `${server.url}token`,
  uploadUrl: `${server.url}upload`,
  revokeUrl: `${server.url}revoke`,
  thumbnailUrl: `${server.url}thumbnails`,
  vault: tokenVault(randomBytes(32)),
};

describe("Google failures", () => {
  test("an expired connection says to reconnect and is not retried", async () => {
    const err = await refreshAccessToken(api, "rt-old").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GoogleError);
    expect((err as GoogleError).message).toBe(YOUTUBE_RECONNECT_MESSAGE);
    expect((err as GoogleError).permanent).toBe(true);
  });

  test("only answers that repeat are permanent: not 401 (token), 408, 429 or 5xx", () => {
    for (const s of [400, 403, 404]) expect(new GoogleError("x", s).permanent).toBe(true);
    for (const s of [401, 408, 429, 500, 503]) expect(new GoogleError("x", s).permanent).toBe(false);
  });
});

describe("AC:PUB-5 Google return address", () => {
  test("the testing project returns straight to the editor on this computer", () => {
    expect(youtubeRedirectUri({})).toBe("http://localhost:3000/api/youtube/callback");
    expect(youtubeRedirectUri({ WEB_PORT: "3300" })).toBe("http://localhost:3300/api/youtube/callback");
  });

  test("the production project returns to the public site, and refuses this computer", () => {
    expect(PRODUCTION_REDIRECT_URI).toBe("https://studio.everyfield.app/youtube/callback");
    expect(youtubeRedirectUri({ STUDIO_GOOGLE_ENV: "production" })).toBe(PRODUCTION_REDIRECT_URI);
    expect(youtubeRedirectUri({ STUDIO_GOOGLE_ENV: "production", YOUTUBE_REDIRECT_URI: "https://studio.everyfield.app/youtube/callback" })).toBe(PRODUCTION_REDIRECT_URI);
    for (const bad of ["http://localhost:3000/api/youtube/callback", "https://localhost/cb", "https://127.0.0.1/cb", "http://studio.everyfield.app/youtube/callback", "nonsense"]) {
      expect(() => youtubeRedirectUri({ STUDIO_GOOGLE_ENV: "production", YOUTUBE_REDIRECT_URI: bad })).toThrow(/STUDIO_GOOGLE_ENV=production/);
    }
  });
});

/** A fake videos.insert that records the metadata Studio sends. */
const inserts: unknown[] = [];
const uploads: Bun.Server<undefined> = Bun.serve({
  port: 0,
  async fetch(req): Promise<Response> {
    inserts.push(await req.json());
    return new Response(null, { status: 200, headers: { location: `${uploads.url}session/1` } });
  },
});
afterAll(() => uploads.stop(true));

describe("who can see an upload", () => {
  test("AC:YT-VISIBILITY each choice is sent as status.privacyStatus; Publish on goes up private with publishAt", async () => {
    const at = "2026-12-13T14:00:00.000Z";
    const cases = [
      [{ visibility: "private", publishAt: null }, { privacyStatus: "private" }],
      [{ visibility: "unlisted", publishAt: null }, { privacyStatus: "unlisted" }],
      [{ visibility: "public", publishAt: null }, { privacyStatus: "public" }],
      // YouTube only schedules a private video; a scheduled pick of Public still goes up private until then.
      [{ visibility: "public", publishAt: at }, { privacyStatus: "private", publishAt: at }],
    ] as const;
    for (const [choice] of cases) {
      await startUpload({ ...api, uploadUrl: `${uploads.url}upload` }, "at", { title: "t", description: "d", ...choice }, 1000);
    }
    expect(inserts.map((b) => (b as { status: unknown }).status)).toEqual(cases.map(([, status]) => ({ ...status, selfDeclaredMadeForKids: false })));
  });
});
