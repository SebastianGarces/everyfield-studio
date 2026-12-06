import { churches, churchSettings, type Db, youtubeConnections } from "@studio/db";
import { type ConnectionsResponse, type YouTubeAccount, type YouTubeConnectProblem, youtubeChannelUrl } from "@studio/shared";
import { eq } from "drizzle-orm";
import { error, json } from "../http.ts";
import { authorizeUrl, exchangeCode, revokeToken, signState, verifyState, type YouTubeApi } from "../youtube/google.ts";
import { feedUrl } from "./podcast.ts";

/** Where the Connections page lives; the callback falls back here when it can't tell where the pastor came from. */
export const CONNECTIONS_PATH = "/settings/connections";

export interface ConnectionsDeps {
  db: Db;
  publicBaseUrl: string;
  youtube: YouTubeApi | null;
  podcastOwnerEmail?: string | null;
}

/** `GET /api/churches/:id/connections`: YouTube, the podcast feed, and their states, for the Connections page. */
export async function getConnections(deps: ConnectionsDeps, churchId: string): Promise<Response> {
  const [row] = await deps.db
    .select({ church: churches, settings: churchSettings, conn: youtubeConnections })
    .from(churches)
    .leftJoin(churchSettings, eq(churchSettings.churchId, churches.id))
    .leftJoin(youtubeConnections, eq(youtubeConnections.churchId, churches.id))
    .where(eq(churches.id, churchId));
  if (!row) return error(404, "church not found");
  const body: ConnectionsResponse = {
    churchId,
    youtube: !deps.youtube
      ? { status: "not_set_up" }
      : row.conn
        ? { status: "connected", ...youtubeAccount(row.conn) }
        : { status: "not_connected", problem: row.settings?.youtubeConnectProblem ?? null },
    podcast: {
      feedUrl: feedUrl(deps.publicBaseUrl, row.church.slug),
      ownerEmailMissing: !(row.settings?.podcastOwnerEmail || deps.podcastOwnerEmail),
      reachable: !isLocalAddress(deps.publicBaseUrl),
    },
  };
  return json(body);
}

/**
 * The connected account as the pages show it: the Google email, the channel once a post has named it, and whether
 * the first public post still has to be confirmed.
 */
export function youtubeAccount(conn: typeof youtubeConnections.$inferSelect): YouTubeAccount {
  return {
    email: conn.googleEmail,
    channel: conn.channelId ? { id: conn.channelId, title: conn.channelTitle ?? conn.channelId, url: youtubeChannelUrl(conn.channelId) } : null,
    confirmPublicPost: !conn.channelId && !conn.publicPostConfirmedAt,
  };
}

/** A URL only this computer can open (`STUDIO_PUBLIC_BASE_URL` left at its localhost default). */
export function isLocalAddress(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname;
    return host === "localhost" || host === "[::1]" || host.startsWith("127.") || host.endsWith(".localhost");
  } catch {
    return true;
  }
}

/** Record why a connect attempt failed (or clear it with null), creating the settings row if needed. */
async function setProblem(db: Db, churchId: string, problem: YouTubeConnectProblem | null): Promise<void> {
  const values = { youtubeConnectProblem: problem, youtubeConnectProblemAt: problem ? new Date() : null };
  await db.insert(churchSettings).values({ churchId, ...values }).onConflictDoUpdate({ target: churchSettings.churchId, set: values });
}

/**
 * `DELETE /api/churches/:id/youtube`: Disconnect. Google is asked to forget the tokens (best effort), and the local
 * copy is deleted either way. Disconnecting twice is fine.
 */
export async function disconnectYouTube(deps: ConnectionsDeps, churchId: string): Promise<Response> {
  const [gone] = await deps.db.delete(youtubeConnections).where(eq(youtubeConnections.churchId, churchId)).returning();
  await setProblem(deps.db, churchId, null);
  if (gone && deps.youtube) {
    let token: string | null = null;
    try {
      token = deps.youtube.vault.open(gone.refreshToken, churchId, "refresh_token");
    } catch (err) {
      console.error("disconnect: the stored token can't be opened, so Google isn't asked to forget it", err);
    }
    if (token) await revokeToken(deps.youtube, token);
  }
  return new Response(null, { status: 204 });
}

const safeReturn = (path: string | null) => (path && path.startsWith("/") && !path.startsWith("//") ? path : CONNECTIONS_PATH);

/** `GET /api/youtube/connect?churchId&returnTo`: send the browser to Google's consent screen. */
export async function youtubeConnect(deps: ConnectionsDeps, url: URL): Promise<Response> {
  if (!deps.youtube) return error(409, "YouTube is not set up on this computer.");
  const churchId = url.searchParams.get("churchId") ?? "";
  const [church] = await deps.db.select({ id: churches.id }).from(churches).where(eq(churches.id, churchId));
  if (!church) return error(404, "church not found");
  const state = await signState(deps.youtube, { churchId, returnTo: safeReturn(url.searchParams.get("returnTo")), issuedAt: Date.now() });
  return Response.redirect(authorizeUrl(deps.youtube, state), 302);
}

const back = (returnTo: string, params: Record<string, string>) =>
  new Response(null, { status: 302, headers: { location: `${returnTo}${returnTo.includes("?") ? "&" : "?"}${new URLSearchParams(params)}` } });

/**
 * `GET /api/youtube/callback?code&state`: save the channel's tokens, then go back to the page the pastor started
 * from: connected, cancelled or failed. A failure is kept on the church so Connections shows it with Try again.
 */
export async function youtubeCallback(deps: ConnectionsDeps, url: URL): Promise<Response> {
  if (!deps.youtube) return back(CONNECTIONS_PATH, { youtube: "error" });
  const state = await verifyState(deps.youtube, url.searchParams.get("state") ?? "");
  // A link older than 15 minutes, or changed: we can't trust which church it was for, so nothing is recorded.
  if (!state) return back(CONNECTIONS_PATH, { youtube: "expired" });
  const fail = async (problem: YouTubeConnectProblem) => {
    await setProblem(deps.db, state.churchId, problem);
    return back(state.returnTo, { youtube: problem });
  };
  const denied = url.searchParams.get("error");
  if (denied) return fail(denied === "access_denied" ? "cancelled" : "failed");
  const code = url.searchParams.get("code");
  if (!code) return fail("failed");
  try {
    const tokens = await exchangeCode(deps.youtube, code);
    if (!tokens.refreshToken) throw new Error("Google returned no refresh token");
    // No channel lookup (that would need youtube.readonly): the first upload's answer names the channel.
    const values = {
      googleEmail: tokens.email,
      channelId: null,
      channelTitle: null,
      // Encrypted at rest (token-vault.ts); only the worker and Disconnect open them.
      refreshToken: deps.youtube.vault.seal(tokens.refreshToken, state.churchId, "refresh_token"),
      accessToken: deps.youtube.vault.seal(tokens.accessToken, state.churchId, "access_token"),
      accessTokenExpiresAt: tokens.expiresAt,
      scope: tokens.scope,
      // A new connection, perhaps another account: its first public post is confirmed again.
      publicPostConfirmedAt: null,
    };
    await deps.db.insert(youtubeConnections).values({ churchId: state.churchId, ...values }).onConflictDoUpdate({ target: youtubeConnections.churchId, set: values });
    await setProblem(deps.db, state.churchId, null);
    return back(state.returnTo, { youtube: "connected" });
  } catch (err) {
    console.error("youtube callback", err);
    return fail("failed");
  }
}
