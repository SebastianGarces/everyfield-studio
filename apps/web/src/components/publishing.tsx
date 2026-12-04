import { type AiFeature, JOB_STEPS, type JobSummary, type SermonDetail } from "@studio/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { aiUsageQuery, publishPodcast, publishYouTube, sermonQuery, youtubeConnectHref } from "../lib/api";
import { formatPreachedOn } from "../lib/format";
import { JobLine } from "./ui";

export const isRunning = (j: JobSummary | null) => j != null && (j.status === "queued" || j.status === "running");

export function useRefresh(id: string) {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: sermonQuery(id).queryKey });
}

/** A small job (YouTube upload, podcast audio, one clip render) as one live line with its elapsed time. */
export function RunningJob({ job }: { job: JobSummary }) {
  const defs = JOB_STEPS[job.kind];
  const current = job.steps.find((s) => s.status === "running") ?? job.steps.find((s) => s.status === "pending");
  const label = defs.find((d) => d.key === current?.key)?.label ?? "Working";
  return (
    <JobLine
      label={job.status === "queued" && job.attempts === 0 ? "Waiting to start…" : `${label}…`}
      detail={current?.detail}
      since={job.createdAt}
      running
    />
  );
}

export function Failure({ job, retryLabel, onRetry, busy }: { job: JobSummary; retryLabel: string; onRetry: () => void; busy: boolean }) {
  return (
    <div role="alert" className="note-danger">
      <p>{job.lastError ?? "Something went wrong."}</p>
      <button type="button" className="mt-2 font-medium underline underline-offset-2" onClick={onRetry} disabled={busy}>
        {retryLabel}
      </button>
    </div>
  );
}

export function ErrorNote({ error }: { error: Error | null }) {
  if (!error) return null;
  return (
    <p role="alert" className="note-danger">
      {error.message}
    </p>
  );
}

function Card({ id, title, icon, children }: { id: string; title: string; icon?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section aria-labelledby={id} className="panel p-5" data-testid={id}>
      <h3 id={id} className="flex items-center gap-2.5 font-semibold tracking-tight">
        {icon}
        {title}
      </h3>
      <div className="mt-3 space-y-3">{children}</div>
    </section>
  );
}

/** YouTube and the podcast feed. Clips live in the media rail; cost lives under Details. */
export function Publishing({ s, youtubeNotice }: { s: SermonDetail; youtubeNotice?: string }) {
  const busyEditing = s.status !== "ready";
  return (
    <section aria-labelledby="publish-heading" className="space-y-4">
      <div>
        <h2 id="publish-heading" className="sr-only">
          Publish
        </h2>
        <p className="text-sm text-muted">Nothing goes to YouTube or the podcast feed until you click Publish.</p>
        {busyEditing && <p className="mt-1 text-sm text-warn">Publishing waits until the new edit finishes.</p>}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <YouTubeCard s={s} disabled={busyEditing} notice={youtubeNotice} />
        <PodcastCard s={s} disabled={busyEditing} />
      </div>
    </section>
  );
}

const Badge = ({ className }: { className: string }) => <span aria-hidden className={`grid size-7 place-items-center rounded-lg ${className}`} />;

const FEATURE_LABEL: Record<AiFeature, string> = { clip_judge: "Clip judge", publishing_copy: "Titles and captions" };
const usd = (n: number) => `$${n > 0 && n < 0.01 ? n.toFixed(4) : n.toFixed(2)}`;
const callCount = (n: number) => `${n} ${n === 1 ? "call" : "calls"}`;

/** What AI cost: this sermon by feature, and every sermon together. Every call is recorded in `ai_usage`. */
export function AiUsageCard({ s }: { s: SermonDetail }) {
  const job = s.publishing.clips.job;
  const { data } = useQuery(aiUsageQuery(s.id, `${job?.id ?? "none"}:${job?.status ?? ""}`));
  if (!data) return null;
  const mine = data.sermon;
  return (
    <Card id="ai-usage-card" title="AI usage">
      {mine && mine.calls > 0 ? (
        <>
          <p className="text-sm">
            <span className="text-ember text-2xl font-semibold tabular-nums">{usd(mine.costUsd)}</span> for this sermon · {callCount(mine.calls)}
            {mine.failedCalls > 0 && `, ${mine.failedCalls} failed`}
          </p>
          <ul className="text-sm text-muted">
            {mine.byFeature.map((f) => (
              <li key={f.feature} className="tabular-nums">
                {FEATURE_LABEL[f.feature]}: {usd(f.costUsd)} · {callCount(f.calls)} ·{" "}
                {Math.round(f.inputTokens + f.cacheReadTokens + f.cacheCreationTokens).toLocaleString()} tokens in, {Math.round(f.outputTokens).toLocaleString()} out
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="text-sm text-muted">No AI calls for this sermon yet.</p>
      )}
      <p className="text-sm">
        All sermons: <span className="font-medium tabular-nums">{usd(data.all.costUsd)}</span> · {callCount(data.all.calls)}
      </p>
      <p className="text-xs text-muted">What these calls would cost on the Claude API. The Claude subscription that runs them isn't charged per call.</p>
    </Card>
  );
}

const YOUTUBE_NOTICE: Record<string, { text: string; tone: "ok" | "error" }> = {
  connected: { text: "YouTube connected.", tone: "ok" },
  denied: { text: "YouTube wasn't connected: access was not allowed.", tone: "error" },
  error: { text: "YouTube couldn't be connected. Try again.", tone: "error" },
};

function YouTubeCard({ s, disabled, notice }: { s: SermonDetail; disabled: boolean; notice?: string }) {
  const yt = s.publishing.youtube;
  const refresh = useRefresh(s.id);
  const suggestion = yt.suggestion;
  const [title, setTitle] = useState(suggestion?.title ?? s.title);
  const [description, setDescription] = useState(
    suggestion?.description ?? [s.title, s.preacher, s.preachedOn ? formatPreachedOn(s.preachedOn) : null].filter(Boolean).join(" · "),
  );
  // AI copy can arrive while the page is open (Make clips writes it): fill the form unless the pastor typed in it.
  const [touched, setTouched] = useState(false);
  const suggestionKey = suggestion ? `${suggestion.title}\n${suggestion.description}` : "";
  const [seenKey, setSeenKey] = useState(suggestionKey);
  if (suggestionKey !== seenKey) {
    setSeenKey(suggestionKey);
    if (suggestion && !touched) {
      setTitle(suggestion.title);
      setDescription(suggestion.description);
    }
  }
  const publish = useMutation({ mutationFn: () => publishYouTube(s.id, { editRevision: s.editRevision, title, description }), onSettled: refresh });
  const running = isRunning(yt.job);
  const failed = yt.job?.status === "failed";
  const shown = notice ? YOUTUBE_NOTICE[notice] : undefined;

  return (
    <Card id="youtube-card" title="YouTube" icon={<Badge className="bg-[oklch(0.6_0.22_27)]" />}>
      {shown && <p className={shown.tone === "ok" ? "note-ok" : "note-danger"}>{shown.text}</p>}
      {!yt.configured ? (
        <div className="text-sm" data-testid="youtube-not-configured">
          <p className="font-medium">YouTube isn't set up on this computer.</p>
          <p className="mt-1 text-muted">
            Add <code className="kbd">YOUTUBE_CLIENT_ID</code> and <code className="kbd">YOUTUBE_CLIENT_SECRET</code> from a Google Cloud OAuth
            client to the environment, then restart Studio.
          </p>
          <button type="button" className="btn-secondary mt-3" disabled>
            Connect YouTube
          </button>
        </div>
      ) : !yt.channel ? (
        <div className="text-sm">
          <p className="text-muted">Connect the church's channel once. Studio can then upload sermons to it as Private videos.</p>
          <a className="btn-primary mt-3" href={youtubeConnectHref(s.churchId, `/sermons/${s.id}`)} data-testid="youtube-connect">
            Connect YouTube
          </a>
          <p className="mt-2 text-xs text-muted">
            Google sends you back to <span className="break-all">{yt.redirectUri}</span>. It must be listed on the OAuth client.
          </p>
        </div>
      ) : (
        <>
          <p className="text-sm text-muted">
            Connected to <span className="font-medium text-ink">{yt.channel.title}</span> ·{" "}
            <a className="underline" href={youtubeConnectHref(s.churchId, `/sermons/${s.id}`)} data-testid="youtube-reconnect">
              Reconnect
            </a>
          </p>
          {yt.video && (
            <p className="note-ok" data-testid="youtube-published">
              On YouTube as <span className="font-medium">Private</span>:{" "}
              <a href={yt.video.url} target="_blank" rel="noreferrer" className="font-medium underline">
                {yt.video.title}
              </a>
              . Google keeps videos from apps it hasn't reviewed Private.
            </p>
          )}
          {running && yt.job && <RunningJob job={yt.job} />}
          {failed && yt.job && yt.needsReconnect ? (
            <div className="note-danger" data-testid="youtube-needs-reconnect">
              <p>Google no longer accepts this YouTube connection. Connect again, then publish.</p>
              <a className="btn-primary mt-2" href={youtubeConnectHref(s.churchId, `/sermons/${s.id}`)}>
                Reconnect YouTube
              </a>
            </div>
          ) : (
            failed && yt.job && <Failure job={yt.job} retryLabel="Try again" busy={publish.isPending} onRetry={() => publish.mutate()} />
          )}
          {!running && !yt.video && (
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                publish.mutate();
              }}
            >
              <div>
                <label htmlFor="yt-title" className="field-label">
                  Title
                </label>
                <input
                  id="yt-title"
                  className="field-input"
                  value={title}
                  maxLength={100}
                  required
                  onChange={(e) => {
                    setTouched(true);
                    setTitle(e.target.value);
                  }}
                />
              </div>
              <div>
                <label htmlFor="yt-description" className="field-label">
                  Description
                </label>
                <textarea
                  id="yt-description"
                  className="field-input"
                  rows={suggestion ? 10 : 3}
                  value={description}
                  maxLength={5000}
                  onChange={(e) => {
                    setTouched(true);
                    setDescription(e.target.value);
                  }}
                />
              </div>
              {suggestion && (
                <p className="text-xs text-muted" data-testid="youtube-suggested">
                  Title and description written by AI from the transcript. Check them and change anything before you publish.
                </p>
              )}
              <button type="submit" className="btn-primary" disabled={disabled || publish.isPending || !title.trim()} data-testid="publish-youtube">
                Publish to YouTube
              </button>
              <p className="text-xs text-muted">Uploads as Private. Google keeps videos from apps it hasn't reviewed Private.</p>
            </form>
          )}
          <ErrorNote error={publish.error} />
        </>
      )}
    </Card>
  );
}

function PodcastCard({ s, disabled }: { s: SermonDetail; disabled: boolean }) {
  const pod = s.publishing.podcast;
  const refresh = useRefresh(s.id);
  const publish = useMutation({ mutationFn: () => publishPodcast(s.id, s.editRevision), onSettled: refresh });
  const running = isRunning(pod.job);
  const stale = pod.episode && pod.episode.editRevision !== s.editRevision;
  return (
    <Card id="podcast-card" title="Podcast (Spotify and Apple Podcasts)" icon={<Badge className="grain bg-ember overflow-hidden" />}>
      {pod.episode ? (
        <p className="note-ok" data-testid="podcast-published">
          Added as an episode: <span className="font-medium">{pod.episode.title}</span>.{" "}
          <a href={pod.episode.audioUrl} className="underline" target="_blank" rel="noreferrer">
            Listen
          </a>
        </p>
      ) : (
        <p className="text-sm text-muted">Adds this sermon's audio as a new episode in the church's podcast feed.</p>
      )}
      <p className="text-sm">
        Feed:{" "}
        <a href={pod.feedUrl} className="break-all font-medium text-brand underline-offset-2 hover:underline" target="_blank" rel="noreferrer" data-testid="podcast-feed-link">
          {pod.feedUrl}
        </a>
      </p>
      <p className="text-xs text-muted">Give this link to Spotify for Creators and Apple Podcasts Connect once. New episodes then show there on their own.</p>
      {pod.ownerEmailMissing && (
        <p className="note-warn" data-testid="podcast-owner-email-missing">
          Set the owner email before submitting to Spotify. Spotify sends its ownership code to it. Add{" "}
          <code className="kbd">STUDIO_PODCAST_OWNER_EMAIL</code> to the environment, then restart Studio.
        </p>
      )}
      {running && pod.job && <RunningJob job={pod.job} />}
      {pod.job?.status === "failed" && <Failure job={pod.job} retryLabel="Try again" busy={publish.isPending} onRetry={() => publish.mutate()} />}
      {stale && !running && <p className="text-sm text-muted">The episode has the earlier edit. Publish again to replace its audio.</p>}
      {(!pod.episode || stale) && !running && pod.job?.status !== "failed" && (
        <button type="button" className="btn-primary" disabled={disabled || publish.isPending} onClick={() => publish.mutate()} data-testid="publish-podcast">
          {stale ? "Publish this edit to podcast" : "Publish to podcast"}
        </button>
      )}
      <ErrorNote error={publish.error} />
    </Card>
  );
}

