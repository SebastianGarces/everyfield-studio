import { needsPublicPostConfirm, type PostedVideo, publicPostConfirmLine, type YouTubeAccount, YOUTUBE_VISIBILITIES, type YouTubeVisibility } from "@studio/shared";
import { useEffect, useId, useState } from "react";

const LABEL: Record<YouTubeVisibility, { name: string; who: string }> = {
  private: { name: "Private", who: "Only you" },
  unlisted: { name: "Unlisted", who: "Anyone with the link" },
  public: { name: "Public", who: "Everyone" },
};

/** Matches the API's rule: Publish on must be at least 5 minutes away. */
const MIN_LEAD_MS = 5 * 60_000;

const pad = (n: number) => String(n).padStart(2, "0");
/** A Date as a `datetime-local` value, in this browser's time zone. */
const toLocalInput = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

export function formatPublishAt(iso: string): string {
  return new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(new Date(iso));
}

export interface YouTubeChoice {
  visibility: YouTubeVisibility;
  /** ISO, or null when Publish on is off. */
  publishAt: string | null;
  /** Why Post can't go yet (a Publish on time that is missing or too soon), or null. */
  problem: string | null;
}

/** The choice as of `now`: a Publish on time that was fine when picked becomes a problem once it is too soon. */
export function youTubeChoice(f: { visibility: YouTubeVisibility; scheduled: boolean; when: string }, now: number): YouTubeChoice {
  const at = f.scheduled && f.when ? new Date(f.when) : null;
  const problem = !f.scheduled
    ? null
    : !at || Number.isNaN(at.getTime())
      ? "Pick a date and time to publish on."
      : at.getTime() - now < MIN_LEAD_MS
        ? "Pick a time at least 5 minutes from now."
        : null;
  return { visibility: f.visibility, publishAt: f.scheduled && at && !problem ? at.toISOString() : null, problem };
}

/** When a fine Publish on time becomes too soon (epoch ms), or null when waiting changes nothing. */
export function turnsTooSoonAt(choice: YouTubeChoice): number | null {
  return choice.publishAt ? new Date(choice.publishAt).getTime() - MIN_LEAD_MS : null;
}

/** Who can see the post (Private by default) and an optional Publish on time. */
export function useYouTubeChoice() {
  const [visibility, setVisibility] = useState<YouTubeVisibility>("private");
  const [scheduled, setScheduled] = useState(false);
  const [when, setWhen] = useState("");
  const [, recheck] = useState(0);
  const choice = youTubeChoice({ visibility, scheduled, when }, Date.now());
  // A page left open: look again the moment the time gets too soon, so Post turns off before the API would refuse.
  const deadline = turnsTooSoonAt(choice);
  useEffect(() => {
    if (deadline == null) return;
    const t = setTimeout(() => recheck((n) => n + 1), Math.min(Math.max(0, deadline - Date.now()) + 50, 2 ** 31 - 1));
    return () => clearTimeout(t);
  }, [deadline]);
  return { choice, visibility, setVisibility, scheduled, setScheduled, when, setWhen };
}

export function YouTubeChoiceFields({ state, disabled }: { state: ReturnType<typeof useYouTubeChoice>; disabled?: boolean }) {
  const id = useId();
  const { choice, visibility, setVisibility, scheduled, setScheduled, when, setWhen } = state;
  return (
    <div className="space-y-3" data-testid="youtube-choice">
      <fieldset disabled={disabled || scheduled}>
        <legend className="field-label">Who can see it</legend>
        <div role="presentation" className="mt-1.5 grid grid-cols-3 gap-1 rounded-xl bg-white/[0.04] p-1 ring-1 ring-line ring-inset">
          {YOUTUBE_VISIBILITIES.map((v) => {
            const on = (scheduled ? "private" : visibility) === v;
            return (
              <label
                key={v}
                className={`flex cursor-pointer flex-col items-center rounded-lg px-2 py-1.5 text-center transition-colors duration-150 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-brand has-[:disabled]:cursor-not-allowed ${on ? "bg-cream text-canvas" : "text-muted hover:bg-white/[0.06] hover:text-ink"}`}
              >
                <input type="radio" className="sr-only" name={`${id}-visibility`} value={v} checked={on} onChange={() => setVisibility(v)} data-testid={`visibility-${v}`} />
                <span className="text-sm font-semibold">{LABEL[v].name}</span>
                <span className={`text-[11px] leading-tight ${on ? "text-canvas/70" : "text-faint"}`}>{LABEL[v].who}</span>
              </label>
            );
          })}
        </div>
      </fieldset>
      <div>
        <label className="inline-flex cursor-pointer items-center gap-2 text-sm font-medium">
          <input type="checkbox" className="size-4 accent-[var(--color-brand)]" checked={scheduled} disabled={disabled} onChange={(e) => setScheduled(e.target.checked)} data-testid="publish-on-toggle" />
          Publish on a date and time
        </label>
        {scheduled && (
          <div className="mt-2">
            <label htmlFor={`${id}-when`} className="field-label">
              Publish on
            </label>
            <input
              id={`${id}-when`}
              type="datetime-local"
              className="field-input [color-scheme:dark]"
              value={when}
              min={toLocalInput(new Date(Date.now() + MIN_LEAD_MS))}
              onChange={(e) => setWhen(e.target.value)}
              disabled={disabled}
              data-testid="publish-on"
            />
          </div>
        )}
      </div>
      <ChoiceNote choice={choice} />
    </div>
  );
}

/** What Post will do, said before he clicks it. */
function ChoiceNote({ choice }: { choice: YouTubeChoice }) {
  if (choice.problem) return <p className="text-xs text-warn">{choice.problem}</p>;
  if (choice.publishAt) {
    return (
      <p className="text-xs text-muted" data-testid="youtube-choice-note">
        Goes up Private now and turns <span className="font-medium text-ink">Public on {formatPublishAt(choice.publishAt)}</span>.
      </p>
    );
  }
  return (
    <p className="text-xs text-muted" data-testid="youtube-choice-note">
      Posts as <span className="font-medium text-ink">{LABEL[choice.visibility].name}</span>. {LABEL[choice.visibility].who} can watch it{choice.visibility === "private" ? " until you change it on YouTube" : ""}.
    </p>
  );
}

/** A title that ends a sentence, without a second mark after its own ("Who Is My Neighbor?"). */
const endSentence = (title: string) => (/[.?!]$/.test(title.trim()) ? title : `${title}.`);

/**
 * A finished post: the channel it went to, who can see it or when it goes live, and a link to it on YouTube. Shown
 * as soon as the upload is done, so a scheduled post to the wrong channel is seen before it turns public.
 */
export function PostedVideoNote({ video, testId }: { video: PostedVideo; testId: string }) {
  // The channel is a link by its own name, so it never reads like the video's link next to it. Posts made before
  // Studio kept the channel just say YouTube.
  const where = video.channel ? (
    <a href={video.channel.url} target="_blank" rel="noreferrer" className="font-semibold underline underline-offset-2" data-testid={`${testId}-channel`}>
      {video.channel.title}
    </a>
  ) : (
    <span data-testid={`${testId}-channel`}>YouTube</span>
  );
  const view = (
    <a href={video.url} target="_blank" rel="noreferrer" className="font-medium underline underline-offset-2" data-testid={`${testId}-link`}>
      View video on YouTube
    </a>
  );
  return (
    <div className="note-ok space-y-1" data-testid={testId}>
      {video.publishAt ? (
        <>
          <p>
            Scheduled on {where}: {endSentence(video.title)}
          </p>
          <p>
            Goes live{" "}
            <span className="font-semibold" data-testid={`${testId}-goes-live`} suppressHydrationWarning>
              {formatPublishAt(video.publishAt)}
            </span>
            . Private until then. {view}
          </p>
        </>
      ) : (
        <p>
          On {where} as <span className="font-medium">{LABEL[video.visibility].name}</span>: {endSentence(video.title)} {view}
        </p>
      )}
    </div>
  );
}

const LINK = "font-medium text-ink underline decoration-white/30 underline-offset-[3px] hover:decoration-brand";

/**
 * Where a post goes. Once a post has named the channel: its name, linked to the channel on YouTube. Until then Studio
 * can't see the channel (upload permission only), so it names the Google account whose channel it is.
 */
export function PostsTo({ account, testId = "youtube-posts-to" }: { account: YouTubeAccount; testId?: string }) {
  if (account.channel) {
    return (
      <span data-testid={testId}>
        Connected to{" "}
        <a href={account.channel.url} target="_blank" rel="noreferrer" className={LINK} data-testid="youtube-channel-link">
          {account.channel.title}
        </a>
      </span>
    );
  }
  return (
    <span data-testid={testId}>
      Posts to the YouTube channel of <span className="font-medium text-ink [overflow-wrap:anywhere]">{account.email ?? "the connected Google account"}</span>
    </span>
  );
}

/**
 * The first Public or Unlisted post on a connection whose channel Studio can't see yet asks one line first, so a
 * wrong Google account isn't found out after a public post. Post sends it; Cancel goes back to the form.
 */
export function usePublicPostConfirm(account: YouTubeAccount | null, choice: YouTubeChoice) {
  const [asking, setAsking] = useState(false);
  const needed = account != null && needsPublicPostConfirm(account, choice);
  return {
    /** Ask first instead of posting? (Also when the API says so: another tab may have been out of date.) */
    shouldAsk: () => needed && !asking,
    ask: () => setAsking(true),
    cancel: () => setAsking(false),
    /** The line is up, and the choice still needs it (switching to Private puts it away). */
    showing: asking && needed,
    line: publicPostConfirmLine(account?.email ?? null),
  };
}

export function PublicPostConfirm({ line, onPost, onCancel, busy }: { line: string; onPost: () => void; onCancel: () => void; busy: boolean }) {
  return (
    <div role="alertdialog" aria-label="Confirm public post" className="note-warn space-y-3" data-testid="public-post-confirm">
      <p>{line}</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-primary" onClick={onPost} disabled={busy} autoFocus data-testid="public-post-confirm-post">
          Post
        </button>
        <button type="button" className="btn-secondary" onClick={onCancel} disabled={busy} data-testid="public-post-confirm-cancel">
          Cancel
        </button>
      </div>
    </div>
  );
}
