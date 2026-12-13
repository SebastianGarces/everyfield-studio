import { type AiFeature, downloadName, JOB_STEPS, type JobSummary, type SermonDetail, showNotesFrom, YOUTUBE_NO_CHANNEL_MESSAGE } from "@studio/shared";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { aiUsageQuery, publishPodcast, publishYouTube, sermonQuery, writeYouTubeCopy, youtubeConnectHref } from "../lib/api";
import { formatPreachedOn } from "../lib/format";
import { problemFromNotice, YouTubeConnectPrompt } from "./connect-youtube";
import { CopyButton, JobLine } from "./ui";
import { ThumbnailPicker, ThumbnailResult } from "./thumbnail";
import { PostedVideoNote, PostsTo, PublicPostConfirm, usePublicPostConfirm, useYouTubeChoice, YouTubeChoiceFields } from "./youtube-post";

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
  // Posting again with the same account fails the same way: the fix is on Connections.
  if (job.lastError === YOUTUBE_NO_CHANNEL_MESSAGE) {
    return (
      <div role="alert" className="note-danger" data-testid="youtube-no-channel">
        <p>{job.lastError}</p>
        <Link to="/settings/connections" className="mt-2 inline-block font-medium underline underline-offset-2">
          Open Connections
        </Link>
      </div>
    );
  }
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
        <p className="text-sm text-muted">Nothing goes to YouTube or the podcast feed until you click Post or Publish.</p>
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

const FEATURE_LABEL: Record<AiFeature, string> = {
  clip_judge: "Clip judge",
  publishing_copy: "Clip titles and captions",
  youtube_copy: "YouTube title and description",
  sermon_start: "Sermon start",
  pause_review: "Pauses",
  short_title: "Short titles for the video",
  benediction: "Benediction",
};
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

function YouTubeCard({ s, disabled, notice }: { s: SermonDetail; disabled: boolean; notice?: string }) {
  const yt = s.publishing.youtube;
  const refresh = useRefresh(s.id);
  const suggestion = yt.suggestion;
  const [title, setTitle] = useState(suggestion?.title ?? s.title);
  const [description, setDescription] = useState(
    suggestion?.description ?? [s.title, s.preacher, s.preachedOn ? formatPreachedOn(s.preachedOn) : null].filter(Boolean).join(" · "),
  );
  // AI copy can arrive while the page is open (the youtube_copy job after an edit): fill the form unless the pastor typed in it.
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
  const choice = useYouTubeChoice();
  const { visibility, publishAt } = choice.choice;
  const confirm = usePublicPostConfirm(yt.account, choice.choice);
  const publish = useMutation({
    mutationFn: (confirmedPublic: boolean = false) => publishYouTube(s.id, { editRevision: s.editRevision, title, description, visibility, publishAt, confirmedPublic }),
    onSuccess: confirm.cancel,
    // The API asks for the confirm too (this page's account was out of date): ask here instead of showing an error.
    onError: (err) => err.message === confirm.line && confirm.ask(),
    onSettled: refresh,
  });
  const running = isRunning(yt.job);
  // Posting while the description is being written would post the placeholder (title · date): wait for it.
  const writing = isRunning(yt.copyJob) && !suggestion && !touched;
  const failed = yt.job?.status === "failed";
  const returnTo = `/sermons/${s.id}?tab=publish`;

  return (
    <Card id="youtube-card" title="YouTube" icon={<Badge className="bg-[oklch(0.6_0.22_27)]" />}>
      {notice === "connected" && yt.account && <p className="note-ok">YouTube connected.</p>}
      {!yt.account ? (
        <YouTubeConnectPrompt youtube={{ ...yt, problem: yt.problem ?? problemFromNotice(notice) }} churchId={s.churchId} returnTo={returnTo} what="this sermon" />
      ) : (
        <>
          <p className="text-sm text-muted">
            <PostsTo account={yt.account} /> ·{" "}
            <a className="underline" href={youtubeConnectHref(s.churchId, returnTo)} data-testid="youtube-reconnect">
              Reconnect
            </a>
          </p>
          {yt.video && <PostedVideoNote video={yt.video} testId="youtube-published" />}
          {yt.video && <ThumbnailResult s={s} />}
          {running && yt.job && <RunningJob job={yt.job} />}
          {failed && yt.job && yt.needsReconnect ? (
            <div className="note-danger" data-testid="youtube-needs-reconnect">
              <p>Google no longer accepts this YouTube connection. Connect again, then publish.</p>
              <a className="btn-primary mt-2" href={youtubeConnectHref(s.churchId, returnTo)}>
                Reconnect YouTube
              </a>
            </div>
          ) : (
            failed && yt.job && <Failure job={yt.job} retryLabel="Try again" busy={publish.isPending} onRetry={() => publish.mutate(false)} />
          )}
          {!running && !yt.video && (
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                if (confirm.shouldAsk()) confirm.ask();
                else publish.mutate(false);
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
              <CopyStatus
                s={s}
                // A suggestion the form doesn't show (it arrived after the pastor typed): offer it instead of dropping it.
                unused={suggestion != null && touched && (suggestion.title !== title || suggestion.description !== description)}
                onUse={() => {
                  if (!suggestion) return;
                  setTitle(suggestion.title);
                  setDescription(suggestion.description);
                  setTouched(false);
                }}
              />
              <ThumbnailPicker s={s} disabled={publish.isPending} />
              <YouTubeChoiceFields state={choice} disabled={publish.isPending} />
              {confirm.showing ? (
                <PublicPostConfirm line={confirm.line} busy={publish.isPending} onPost={() => publish.mutate(true)} onCancel={confirm.cancel} />
              ) : (
                <button
                  type="submit"
                  className="btn-primary"
                  disabled={disabled || writing || publish.isPending || !title.trim() || choice.choice.problem != null}
                  data-testid="publish-youtube"
                >
                  Post to YouTube
                </button>
              )}
            </form>
          )}
          <ErrorNote error={publish.error?.message === confirm.line ? null : publish.error} />
        </>
      )}
    </Card>
  );
}

/**
 * Where the AI-written title and description stand: written (Rewrite with AI, e.g. for an older one-paragraph
 * suggestion), being written (after every edit), failed (Try again), or never asked for (a sermon edited before
 * Studio wrote them on its own).
 */
function CopyStatus({ s, unused, onUse }: { s: SermonDetail; unused: boolean; onUse: () => void }) {
  const { copyJob: job, suggestion } = s.publishing.youtube;
  const refresh = useRefresh(s.id);
  const write = useMutation({ mutationFn: () => writeYouTubeCopy(s.id, s.editRevision), onSettled: refresh });
  if (job && isRunning(job)) return <RunningJob job={job} />;
  // A rewrite that failed or skipped says so; the earlier suggestion stays in the form.
  const skipped = job?.status === "succeeded" ? job.steps.find((st) => st.status === "skipped" && st.detail !== "Already written for this edit")?.detail : null;
  const problem = job?.status === "failed" ? (job.lastError ?? "AI couldn't write a description.") : skipped ? `No new AI description: ${skipped}.` : null;
  if (suggestion) {
    return (
      <div className="space-y-1">
        {problem && <p className="text-xs text-muted">{problem}</p>}
        {unused && (
          <p className="text-xs" data-testid="youtube-suggestion-unused">
            A new AI title and description are ready; the form still has your text.{" "}
            <button type="button" className="font-medium underline underline-offset-2" onClick={onUse} data-testid="use-youtube-suggestion">
              Use them
            </button>
          </p>
        )}
        <p className="text-xs text-muted" data-testid="youtube-suggested">
          Title and description written by AI from the transcript. Check them, especially names, and change anything before you post.{" "}
          <button type="button" className="font-medium underline underline-offset-2" disabled={write.isPending} onClick={() => write.mutate()} data-testid="rewrite-youtube-copy">
            Rewrite with AI
          </button>
        </p>
        <ErrorNote error={write.error} />
      </div>
    );
  }
  if (job && !problem) return null;
  return (
    <div className="space-y-1 text-sm" data-testid="youtube-copy-status">
      {problem && <p className="text-muted">{problem}</p>}
      <button type="button" className="btn-secondary" disabled={write.isPending} onClick={() => write.mutate()} data-testid="write-youtube-copy">
        {job ? "Try again" : "Write title and description with AI"}
      </button>
      <ErrorNote error={write.error} />
    </div>
  );
}

/**
 * For uploading an episode to Spotify for Creators by hand: the finished edit as a video (bumpers included, the file
 * that goes to YouTube), its audio as an MP3, and the title and show notes to paste. The title and notes are the
 * YouTube suggestion without its Chapters block; before Studio has written one, the sermon's own details.
 */
function SpotifyDownload({ s, masterUrl }: { s: SermonDetail; masterUrl: string }) {
  const suggestion = s.publishing.youtube.suggestion;
  const video = downloadName(s.title, s.preachedOn, "mp4");
  const audio = downloadName(s.title, s.preachedOn, "mp3");
  const title = suggestion?.title ?? s.title;
  const notes = suggestion
    ? showNotesFrom(suggestion.description)
    : [s.title, s.preacher, s.preachedOn ? formatPreachedOn(s.preachedOn) : null].filter(Boolean).join(" · ");
  return (
    <div className="space-y-3 border-b border-line pb-4" data-testid="spotify-download">
      <p className="text-sm text-muted">The finished sermon video with its opening and closing clips, ready to upload to Spotify for Creators.</p>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <a className="btn-primary" href={`${masterUrl}?download=${video}`} download={video} data-testid="download-for-spotify">
          Download for Spotify
        </a>
        <a className="text-sm font-medium text-brand underline-offset-2 hover:underline" href={`/api/sermons/${s.id}/audio.mp3`} download={audio} data-testid="download-mp3">
          Audio only (MP3)
        </a>
      </div>
      <p className="text-xs text-muted">The MP3 can take a minute to start the first time.</p>
      <CopyField label="Episode title" text={title} testId="copy-episode-title" />
      <CopyField label="Show notes" text={notes} testId="copy-show-notes" long />
      {!suggestion && <p className="text-xs text-muted">Studio hasn't written a title and show notes for this edit yet, so these come from the sermon's details.</p>}
    </div>
  );
}

function CopyField({ label, text, testId, long = false }: { label: string; text: string; testId: string; long?: boolean }) {
  return (
    <div className="min-w-0">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-muted">{label}</span>
        <CopyButton text={text} testId={testId} label={`Copy ${label.toLowerCase()}`} />
      </div>
      <p className={`mt-1 text-sm break-words whitespace-pre-line ${long ? "line-clamp-4" : ""}`}>{text}</p>
    </div>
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
      {s.status === "ready" && s.masterUrl && <SpotifyDownload s={s} masterUrl={s.masterUrl} />}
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
          Spotify emails a code to the show's owner to confirm it's yours, and no owner email is set yet. Ask whoever runs Studio to add one
          before you add the show to Spotify.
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

