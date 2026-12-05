import { type PostedVideo, YOUTUBE_VISIBILITIES, type YouTubeVisibility } from "@studio/shared";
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

/** A finished post: where it is and who can see it, or when it goes public. */
export function PostedVideoNote({ video, testId }: { video: PostedVideo; testId: string }) {
  const link = (
    <a href={video.url} target="_blank" rel="noreferrer" className="font-medium underline">
      {video.title}
    </a>
  );
  return (
    <p className="note-ok" data-testid={testId}>
      {video.publishAt ? (
        <>
          Scheduled on YouTube: {link}. Private until{" "}
          <span className="font-medium" suppressHydrationWarning>
            {formatPublishAt(video.publishAt)}
          </span>
          , then Public.
        </>
      ) : (
        <>
          On YouTube as <span className="font-medium">{LABEL[video.visibility].name}</span>: {link}
        </>
      )}
    </p>
  );
}
