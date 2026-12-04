import { afterAll, describe, expect, test } from "bun:test";
import { GoogleError, PRODUCTION_REDIRECT_URI, refreshAccessToken, YOUTUBE_RECONNECT_MESSAGE, youtubeRedirectUri, type YouTubeApi } from "./google.ts";

/** Google's token endpoint after a refresh token was revoked or (Testing mode) turned 7 days old. */
const server = Bun.serve({ port: 0, fetch: () => Response.json({ error: "invalid_grant", error_description: "Token has been expired or revoked." }, { status: 400 }) });
afterAll(() => server.stop(true));
const api: YouTubeApi = {
  clientId: "c",
  clientSecret: "s",
  redirectUri: "http://localhost:3000/api/youtube/callback",
  authUrl: `${server.url}auth`,
  tokenUrl: `${server.url}token`,
  apiBase: `${server.url}yt`,
  uploadUrl: `${server.url}upload`,
  revokeUrl: `${server.url}revoke`,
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
