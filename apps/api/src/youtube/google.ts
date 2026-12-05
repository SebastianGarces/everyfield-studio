import type { YouTubeVisibility } from "@studio/shared";
import { timingSafeEqual } from "node:crypto";

/**
 * YouTube Data API v3: OAuth 2.0 (web server flow, offline access) and resumable video upload.
 *
 * Endpoints are fields, not constants, so tests point them at a local fake of Google. Credentials come from
 * the process environment (`YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET`); this module never reads `.env`.
 * Who can see an upload is the pastor's choice (`VideoMetadata.visibility`, Private by default); since Nov 2026
 * Google no longer forces uploads from unverified projects to Private.
 */

export interface YouTubeApi {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  authUrl: string;
  tokenUrl: string;
  apiBase: string;
  uploadUrl: string;
  revokeUrl: string;
  /** thumbnails.set (media upload). The youtube.upload scope covers it. */
  thumbnailUrl: string;
  /** Bytes per upload request; a multiple of 256 KiB (Google's rule). Tests use a small one. */
  chunkBytes?: number;
}

/** 16 MiB: a progress update every few seconds on a church uplink, and a drop costs at most one chunk. */
export const UPLOAD_CHUNK_BYTES = 16 * 1024 * 1024;

export const GOOGLE_ENDPOINTS = {
  authUrl: "https://accounts.google.com/o/oauth2/v2/auth",
  tokenUrl: "https://oauth2.googleapis.com/token",
  apiBase: "https://www.googleapis.com/youtube/v3",
  uploadUrl: "https://www.googleapis.com/upload/youtube/v3/videos",
  revokeUrl: "https://oauth2.googleapis.com/revoke",
  thumbnailUrl: "https://www.googleapis.com/upload/youtube/v3/thumbnails/set",
} as const;

/** Upload a video, and read the channel's own name so the page can say which channel is connected. */
export const YOUTUBE_SCOPES = ["https://www.googleapis.com/auth/youtube.upload", "https://www.googleapis.com/auth/youtube.readonly"];

/**
 * The production Google project's return address: a static page on the public site (apps/site) that hands the code
 * and state on to the editor running on this computer, at `/api/youtube/callback`.
 */
export const PRODUCTION_REDIRECT_URI = "https://studio.everyfield.app/youtube/callback";

const isLocalHost = (host: string) => host === "localhost" || host === "[::1]" || host.startsWith("127.") || host.endsWith(".localhost");

/**
 * Where Google sends the browser back. The testing project (default) returns straight to the editor: the web app
 * proxies `/api/*` to this API. With `STUDIO_GOOGLE_ENV=production` (the Everyfield-owned, verified project) it is
 * `YOUTUBE_REDIRECT_URI` or the public site's return page, and never this computer: Google verifies every return
 * address's domain.
 */
export function youtubeRedirectUri(env: Record<string, string | undefined> = process.env): string {
  const configured = env.YOUTUBE_REDIRECT_URI?.trim();
  if (env.STUDIO_GOOGLE_ENV?.trim() === "production") {
    const uri = configured || PRODUCTION_REDIRECT_URI;
    let ok = false;
    try {
      const u = new URL(uri);
      ok = u.protocol === "https:" && !isLocalHost(u.hostname);
    } catch {}
    if (!ok) throw new Error(`STUDIO_GOOGLE_ENV=production needs an https YOUTUBE_REDIRECT_URI on the public site, not ${uri}`);
    return uri;
  }
  return configured || `http://localhost:${env.WEB_PORT || 3000}/api/youtube/callback`;
}

/** The configured API, or null when the client id or secret is missing (the page then says how to set it up). */
export function youtubeFromEnv(env: Record<string, string | undefined> = process.env): YouTubeApi | null {
  const clientId = env.YOUTUBE_CLIENT_ID?.trim();
  const clientSecret = env.YOUTUBE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret, redirectUri: youtubeRedirectUri(env), ...GOOGLE_ENDPOINTS };
}

export function watchUrl(videoId: string): string {
  return `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
}

// ── OAuth state: signed, so a callback can only connect the church the connect link was made for. ──

const enc = new TextEncoder();
const b64url = (bytes: ArrayBuffer | Uint8Array) => Buffer.from(bytes as Uint8Array).toString("base64url");

async function hmac(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url(await crypto.subtle.sign("HMAC", key, enc.encode(data)));
}

export interface OAuthState {
  churchId: string;
  /** A same-site path to come back to, e.g. `/sermons/<id>`. */
  returnTo: string;
  issuedAt: number;
}

export async function signState(api: YouTubeApi, state: OAuthState): Promise<string> {
  const body = b64url(enc.encode(JSON.stringify(state)));
  return `${body}.${await hmac(api.clientSecret, body)}`;
}

/** The state if its signature holds and it is under 15 minutes old; otherwise null. */
export async function verifyState(api: YouTubeApi, token: string, now = Date.now()): Promise<OAuthState | null> {
  const [body, sig] = token.split(".");
  if (!body || !sig) return null;
  const expected = await hmac(api.clientSecret, body);
  if (expected.length !== sig.length || !timingSafeEqual(enc.encode(expected), enc.encode(sig))) return null;
  try {
    const state = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as OAuthState;
    if (now - state.issuedAt > 15 * 60_000 || !state.returnTo.startsWith("/") || state.returnTo.startsWith("//")) return null;
    return state;
  } catch {
    return null;
  }
}

export function authorizeUrl(api: YouTubeApi, state: string): string {
  const u = new URL(api.authUrl);
  u.search = new URLSearchParams({
    client_id: api.clientId,
    redirect_uri: api.redirectUri,
    response_type: "code",
    scope: YOUTUBE_SCOPES.join(" "),
    access_type: "offline",
    // Always ask, so Google returns a refresh token even when the account approved the app before.
    prompt: "consent",
    include_granted_scopes: "true",
    state,
  }).toString();
  return u.toString();
}

export interface Tokens {
  accessToken: string;
  expiresAt: Date;
  refreshToken: string | null;
  scope: string | null;
}

async function tokenRequest(api: YouTubeApi, params: Record<string, string>, signal?: AbortSignal): Promise<Tokens> {
  const res = await fetch(api.tokenUrl, {
    signal,
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: api.clientId, client_secret: api.clientSecret, ...params }),
  });
  const body = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; refresh_token?: string; scope?: string; error?: string; error_description?: string };
  if (!res.ok || !body.access_token) {
    if (body.error === "invalid_grant") {
      // Revoked, or expired: Google ends refresh tokens after 7 days while the project is in Testing mode.
      throw new GoogleError(YOUTUBE_RECONNECT_MESSAGE, res.status, "invalid_grant");
    }
    throw new GoogleError(`Google refused the sign-in (${body.error ?? res.status}${body.error_description ? `: ${body.error_description}` : ""})`, res.status, body.error);
  }
  return {
    accessToken: body.access_token,
    expiresAt: new Date(Date.now() + (body.expires_in ?? 3600) * 1000),
    refreshToken: body.refresh_token ?? null,
    scope: body.scope ?? null,
  };
}

export function exchangeCode(api: YouTubeApi, code: string): Promise<Tokens> {
  return tokenRequest(api, { code, grant_type: "authorization_code", redirect_uri: api.redirectUri });
}

export function refreshAccessToken(api: YouTubeApi, refreshToken: string, signal?: AbortSignal): Promise<Tokens> {
  return tokenRequest(api, { refresh_token: refreshToken, grant_type: "refresh_token" }, signal);
}

/**
 * Tell Google to forget this connection (Disconnect). Best effort: the local tokens are deleted either way, and a
 * token Google already dropped answers 400, which is the same outcome.
 */
export async function revokeToken(api: YouTubeApi, token: string): Promise<boolean> {
  try {
    const res = await fetch(api.revokeUrl, {
      method: "POST",
      signal: AbortSignal.timeout(5000),
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token }),
    });
    if (res.ok) return true;
    // Google answers `invalid_token` for a token that is already revoked or expired: its access is gone either way.
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    return res.status === 400 && body.error === "invalid_token";
  } catch {
    return false;
  }
}

/** The failure the page turns into a Reconnect YouTube button. */
export const YOUTUBE_RECONNECT_MESSAGE = "Google no longer accepts this YouTube connection. Click Reconnect YouTube, then publish again.";

export class GoogleError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** Google's reason, e.g. `invalid_grant`, `invalidTitle`, `quotaExceeded`. */
    readonly reason?: string,
  ) {
    super(message);
    this.name = "GoogleError";
  }

  /** True when trying again gives the same answer: a 4xx other than 401 (token), 408 (timeout) or 429 (rate). */
  get permanent(): boolean {
    return this.reason === "invalid_grant" || (this.status >= 400 && this.status < 500 && ![401, 408, 429].includes(this.status));
  }
}

async function googleError(res: Response, what: string): Promise<GoogleError> {
  const body = (await res.json().catch(() => null)) as { error?: { message?: string; errors?: { reason?: string }[] } } | null;
  const reason = body?.error?.errors?.[0]?.reason;
  const message = body?.error?.message ?? res.statusText;
  if (reason === "uploadLimitExceeded" || reason === "quotaExceeded") return new GoogleError(`YouTube's daily limit is used up (${reason}). Try again tomorrow.`, res.status, reason);
  return new GoogleError(`${what} failed (${res.status}${reason ? ` ${reason}` : ""}): ${message}`, res.status, reason);
}

/** The reason on the error `myChannel` throws when the account has no channel. */
export const NO_CHANNEL = "noChannel";

/** The signed-in account's own channel. */
export async function myChannel(api: YouTubeApi, accessToken: string, signal?: AbortSignal): Promise<{ id: string; title: string }> {
  const res = await fetch(`${api.apiBase}/channels?part=snippet&mine=true`, { signal, headers: { authorization: `Bearer ${accessToken}` } });
  if (!res.ok) throw await googleError(res, "Reading the channel");
  const body = (await res.json()) as { items?: { id: string; snippet?: { title?: string } }[] };
  const ch = body.items?.[0];
  if (!ch) throw new GoogleError("This Google account has no YouTube channel. Create one at youtube.com, then connect again.", 404, NO_CHANNEL);
  return { id: ch.id, title: ch.snippet?.title ?? ch.id };
}

export interface VideoMetadata {
  title: string;
  description: string;
  visibility: YouTubeVisibility;
  /** Publish on (ISO): the video goes up Private and YouTube makes it public at this time. */
  publishAt: string | null;
}

/** `status` for videos.insert: a scheduled post must be `private` with `publishAt`, or YouTube rejects it. */
export function uploadStatusFields(meta: Pick<VideoMetadata, "visibility" | "publishAt">) {
  return meta.publishAt ? { privacyStatus: "private" as const, publishAt: meta.publishAt } : { privacyStatus: meta.visibility };
}

/** Start a resumable upload session. Returns the session URI that the bytes go to. */
export async function startUpload(api: YouTubeApi, accessToken: string, meta: VideoMetadata, size: number, signal?: AbortSignal): Promise<string> {
  const res = await fetch(`${api.uploadUrl}?uploadType=resumable&part=snippet,status`, {
    method: "POST",
    signal,
    headers: {
      authorization: `Bearer ${accessToken}`,
      "content-type": "application/json; charset=UTF-8",
      "x-upload-content-length": String(size),
      "x-upload-content-type": "video/mp4",
    },
    body: JSON.stringify({
      snippet: { title: meta.title, description: meta.description, categoryId: "29" /* Nonprofits & Activism */ },
      status: { ...uploadStatusFields(meta), selfDeclaredMadeForKids: false },
    }),
  });
  if (!res.ok) throw await googleError(res, "Starting the upload");
  const uri = res.headers.get("location");
  if (!uri) throw new GoogleError("YouTube did not return an upload address", res.status);
  return uri;
}

export type UploadProgress = { done: true; videoId: string } | { done: false; nextByte: number } | { gone: true };

function progressFrom(res: Response): UploadProgress | null {
  if (res.status === 308) {
    const range = res.headers.get("range"); // "bytes=0-1234"
    const m = range ? /bytes=0-(\d+)/.exec(range) : null;
    return { done: false, nextByte: m ? Number(m[1]) + 1 : 0 };
  }
  if (res.status === 404 || res.status === 410) return { gone: true };
  return null;
}

/** Ask a session how far it got (after a crash or a dropped connection). */
export async function uploadStatus(sessionUri: string, accessToken: string, size: number, signal?: AbortSignal): Promise<UploadProgress> {
  const res = await fetch(sessionUri, {
    method: "PUT",
    signal,
    headers: { authorization: `Bearer ${accessToken}`, "content-range": `bytes */${size}`, "content-length": "0" },
  });
  const p = progressFrom(res);
  if (p) return p;
  if (res.ok) return { done: true, videoId: ((await res.json()) as { id: string }).id };
  throw await googleError(res, "Checking the upload");
}

/**
 * Send one chunk starting at `fromByte`. Google answers 308 with the bytes it has (the next chunk starts
 * there, which may be before the end of this one) or, after the last chunk, the video.
 */
export async function sendChunk(sessionUri: string, accessToken: string, file: Blob, fromByte: number, chunkBytes: number, signal?: AbortSignal): Promise<UploadProgress> {
  const size = file.size;
  const end = Math.min(fromByte + chunkBytes, size); // exclusive
  const res = await fetch(sessionUri, {
    method: "PUT",
    signal,
    headers: {
      authorization: `Bearer ${accessToken}`,
      "content-type": "video/mp4",
      "content-length": String(end - fromByte),
      "content-range": `bytes ${fromByte}-${end - 1}/${size}`,
    },
    body: file.slice(fromByte, end),
  });
  const p = progressFrom(res);
  if (p) return p;
  if (res.ok) return { done: true, videoId: ((await res.json()) as { id: string }).id };
  throw await googleError(res, "Uploading the video");
}

/** Set a video's custom thumbnail (thumbnails.set): the image bytes as the request body. */
export async function setThumbnail(api: YouTubeApi, accessToken: string, videoId: string, image: Blob, contentType: string, signal?: AbortSignal): Promise<void> {
  const res = await fetch(`${api.thumbnailUrl}?videoId=${encodeURIComponent(videoId)}`, {
    method: "POST",
    signal,
    headers: { authorization: `Bearer ${accessToken}`, "content-type": contentType, "content-length": String(image.size) },
    body: image,
  });
  if (!res.ok) throw await googleError(res, "Setting the thumbnail");
}

/**
 * Why YouTube didn't take a thumbnail, in words for the pastor. The commonest cause: custom thumbnails need a
 * phone-verified channel, and YouTube answers 403 until it is.
 */
export function thumbnailProblem(err: unknown): string {
  if (err instanceof GoogleError) {
    if (err.status === 403) return "YouTube didn't take the thumbnail: this channel can't use custom thumbnails yet. Verify the channel at youtube.com/verify, then try again.";
    if (err.status === 413 || err.reason === "mediaBodyTooLarge") return "YouTube didn't take the thumbnail: the image is over 2 MB.";
    if (err.reason === "invalidImage") return "YouTube didn't take the thumbnail: it couldn't read the image. Pick another one.";
    if (err.status === 401 || err.reason === "invalid_grant") return "YouTube didn't take the thumbnail: the connection needs to be renewed. Reconnect YouTube, then try again.";
  }
  return "YouTube didn't take the thumbnail. The video is up; try the thumbnail again in a minute.";
}
