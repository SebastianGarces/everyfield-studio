import type { YouTubeAccount, YouTubeConnectProblem } from "@studio/shared";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { youtubeConnectHref } from "../lib/api";

/**
 * What the pastor sees after a Connect YouTube attempt did not connect. `expired` only comes back in the URL:
 * a sign-in link that took too long can't be tied to a church, so nothing is stored for it.
 */
export type ConnectProblem = YouTubeConnectProblem | "expired";

export const CONNECT_PROBLEM_TEXT: Record<ConnectProblem, string> = {
  cancelled: "The Google sign-in was cancelled, so YouTube isn't connected.",
  failed: "Google didn't finish connecting YouTube. Wait a minute, then try again.",
  expired: "The Google sign-in took too long and expired.",
  revoked: "Google no longer lets Studio post to this YouTube account, so Studio removed the connection. Reconnect to post again.",
};

/** The `?youtube=` value Google's return leaves in the URL, when it names a failure. */
export function problemFromNotice(notice: string | undefined): ConnectProblem | null {
  return notice && notice in CONNECT_PROBLEM_TEXT ? (notice as ConnectProblem) : null;
}

/** Who posts go to, in one phrase: the channel once a post has named it, else the Google account's email. */
export function postsTo(account: YouTubeAccount): string {
  return account.channel?.title ?? account.email ?? "the connected YouTube account";
}

/**
 * Connect YouTube (or Try again): a full-page trip to Google's sign-in that comes back to `returnTo`. Shows
 * Connecting… from the click until the browser leaves, and resets if the pastor comes back with the Back button.
 */
export function ConnectYouTubeButton({ churchId, returnTo, label = "Connect YouTube", className = "btn-primary" }: { churchId: string; returnTo: string; label?: string; className?: string }) {
  const [connecting, setConnecting] = useState(false);
  useEffect(() => {
    const reset = (e: PageTransitionEvent) => e.persisted && setConnecting(false);
    window.addEventListener("pageshow", reset);
    return () => window.removeEventListener("pageshow", reset);
  }, []);
  return (
    <a
      className={`${className} ${connecting ? "pointer-events-none" : ""}`}
      href={youtubeConnectHref(churchId, returnTo)}
      aria-disabled={connecting || undefined}
      onClick={() => setConnecting(true)}
      data-testid="youtube-connect"
    >
      {connecting ? (
        <>
          <span aria-hidden className="size-3.5 shrink-0 rounded-full border-2 border-current/25 border-t-current motion-safe:animate-spin" />
          <span aria-live="polite">Connecting…</span>
        </>
      ) : (
        label
      )}
    </a>
  );
}

export interface YouTubeStatus {
  configured: boolean;
  /** The connected Google account; null while YouTube isn't connected. */
  account: YouTubeAccount | null;
  problem: ConnectProblem | null;
}

/**
 * The inline Connect YouTube prompt on a clip's Post tab and the sermon's Publish view. Renders nothing once the
 * channel is connected. Without Google sign-in credentials it says Not set up yet, with nothing to click.
 */
export function YouTubeConnectPrompt({ youtube, churchId, returnTo, what }: { youtube: YouTubeStatus; churchId: string; returnTo: string; what: string }) {
  if (youtube.account) return null;
  if (!youtube.configured) {
    return (
      <div className="note-muted" data-testid="youtube-not-set-up">
        <p className="font-medium text-ink">YouTube: Not set up yet</p>
        <p className="mt-0.5">Posting to YouTube isn't ready on this Studio yet. You can still download {what} and upload it yourself.</p>
      </div>
    );
  }
  const problem = youtube.problem;
  return (
    <div className={problem ? "note-danger" : "rounded-xl bg-white/[0.04] px-4 py-3.5 ring-1 ring-line ring-inset"} role={problem ? "alert" : undefined} data-testid="youtube-connect-prompt">
      {problem ? (
        <p>{CONNECT_PROBLEM_TEXT[problem]}</p>
      ) : (
        <>
          <p className="text-sm font-medium text-ink">Connect YouTube to post {what}</p>
          <p className="mt-0.5 text-sm text-muted">Sign in with the church's YouTube account once. You'll come right back here.</p>
        </>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
        <ConnectYouTubeButton churchId={churchId} returnTo={returnTo} label={problem === "revoked" ? "Reconnect YouTube" : problem ? "Try again" : "Connect YouTube"} />
        <Link to="/settings/connections" className="text-sm text-muted underline-offset-2 hover:text-ink hover:underline">
          All connections
        </Link>
      </div>
    </div>
  );
}
