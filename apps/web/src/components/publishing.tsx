import { type AiFeature, CLIP_RULES, type ClipSummary, JOB_STEPS, type JobSummary, type SermonDetail } from "@studio/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { aiUsageQuery, editCaptions, editClipPost, makeClips, publishPodcast, publishYouTube, removeClip, sermonQuery, youtubeConnectHref } from "../lib/api";
import { formatPreachedOn, formatTimestamp } from "../lib/format";
import { ClipTrimEditor } from "./clip-trim";

const isRunning = (j: JobSummary | null) => j != null && (j.status === "queued" || j.status === "running");

function useRefresh(id: string) {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: sermonQuery(id).queryKey });
}

/** "Uploading… · Sending 412 MB" from a job's running step. */
function JobLine({ job }: { job: JobSummary }) {
  const defs = JOB_STEPS[job.kind];
  const current = job.steps.find((s) => s.status === "running") ?? job.steps.find((s) => s.status === "pending");
  const label = defs.find((d) => d.key === current?.key)?.label ?? "Working";
  return (
    <p className="flex items-center gap-2 text-sm" aria-live="polite">
      <span aria-hidden className="size-2 rounded-full bg-brand motion-safe:animate-pulse" />
      {job.status === "queued" && job.attempts === 0 ? "Waiting to start…" : `${label}…`}
      {current?.detail && <span className="text-muted tabular-nums">{current.detail}</span>}
    </p>
  );
}

function Failure({ job, retryLabel, onRetry, busy }: { job: JobSummary; retryLabel: string; onRetry: () => void; busy: boolean }) {
  return (
    <div role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
      <p>{job.lastError ?? "Something went wrong."}</p>
      <button type="button" className="mt-2 font-medium underline" onClick={onRetry} disabled={busy}>
        {retryLabel}
      </button>
    </div>
  );
}

function ErrorNote({ error }: { error: Error | null }) {
  if (!error) return null;
  return (
    <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
      {error.message}
    </p>
  );
}

function Card({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <section aria-labelledby={id} className="rounded-xl border border-line bg-white p-5" data-testid={id}>
      <h3 id={id} className="font-medium">
        {title}
      </h3>
      <div className="mt-2 space-y-3">{children}</div>
    </section>
  );
}

export function Publishing({ s, youtubeNotice }: { s: SermonDetail; youtubeNotice?: string }) {
  const busyEditing = s.status !== "ready";
  return (
    <section aria-labelledby="publish-heading" className="space-y-4">
      <div>
        <h2 id="publish-heading" className="font-medium">
          Publish
        </h2>
        <p className="mt-0.5 text-sm text-muted">Nothing goes to YouTube or the podcast feed until you click Publish.</p>
        {busyEditing && <p className="mt-1 text-sm text-muted">Publishing waits until the new edit finishes.</p>}
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <YouTubeCard s={s} disabled={busyEditing} notice={youtubeNotice} />
        <PodcastCard s={s} disabled={busyEditing} />
      </div>
      <ClipsCard s={s} disabled={busyEditing} />
      <AiUsageCard s={s} />
    </section>
  );
}

const FEATURE_LABEL: Record<AiFeature, string> = { clip_judge: "Clip judge", publishing_copy: "Titles and captions" };
const usd = (n: number) => `$${n > 0 && n < 0.01 ? n.toFixed(4) : n.toFixed(2)}`;
const callCount = (n: number) => `${n} ${n === 1 ? "call" : "calls"}`;

/** What AI cost: this sermon by feature, and every sermon together. Every call is recorded in `ai_usage`. */
function AiUsageCard({ s }: { s: SermonDetail }) {
  const job = s.publishing.clips.job;
  const { data } = useQuery(aiUsageQuery(s.id, `${job?.id ?? "none"}:${job?.status ?? ""}`));
  if (!data) return null;
  const mine = data.sermon;
  return (
    <Card id="ai-usage-card" title="AI usage">
      {mine && mine.calls > 0 ? (
        <>
          <p className="text-sm">
            <span className="font-medium tabular-nums">{usd(mine.costUsd)}</span> for this sermon · {callCount(mine.calls)}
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
    <Card id="youtube-card" title="YouTube">
      {shown && <p className={`rounded-lg px-3 py-2 text-sm ${shown.tone === "ok" ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-700"}`}>{shown.text}</p>}
      {!yt.configured ? (
        <div className="text-sm" data-testid="youtube-not-configured">
          <p className="font-medium">YouTube isn't set up on this computer.</p>
          <p className="mt-1 text-muted">
            Add <code className="text-xs">YOUTUBE_CLIENT_ID</code> and <code className="text-xs">YOUTUBE_CLIENT_SECRET</code> from a Google Cloud OAuth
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
            <p className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-900" data-testid="youtube-published">
              On YouTube as <span className="font-medium">Private</span>:{" "}
              <a href={yt.video.url} target="_blank" rel="noreferrer" className="font-medium underline">
                {yt.video.title}
              </a>
              . Google keeps videos from apps it hasn't reviewed Private.
            </p>
          )}
          {running && yt.job && <JobLine job={yt.job} />}
          {failed && yt.job && yt.needsReconnect ? (
            <div className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700" data-testid="youtube-needs-reconnect">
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
    <Card id="podcast-card" title="Podcast (Spotify and Apple Podcasts)">
      {pod.episode ? (
        <p className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-900" data-testid="podcast-published">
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
        <a href={pod.feedUrl} className="break-all font-medium text-brand hover:underline" target="_blank" rel="noreferrer" data-testid="podcast-feed-link">
          {pod.feedUrl}
        </a>
      </p>
      <p className="text-xs text-muted">Give this link to Spotify for Creators and Apple Podcasts Connect once. New episodes then show there on their own.</p>
      {pod.ownerEmailMissing && (
        <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900" data-testid="podcast-owner-email-missing">
          Set the owner email before submitting to Spotify. Spotify sends its ownership code to it. Add{" "}
          <code className="text-xs">STUDIO_PODCAST_OWNER_EMAIL</code> to the environment, then restart Studio.
        </p>
      )}
      {running && pod.job && <JobLine job={pod.job} />}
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

function ClipsCard({ s, disabled }: { s: SermonDetail; disabled: boolean }) {
  const c = s.publishing.clips;
  const refresh = useRefresh(s.id);
  const make = useMutation({ mutationFn: () => makeClips(s.id, s.editRevision), onSettled: refresh });
  const current = c.clips.filter((x) => x.editRevision === s.editRevision);
  const earlier = c.clips.filter((x) => x.editRevision !== s.editRevision);
  const running = isRunning(c.job);
  const made = c.job?.status === "succeeded";
  const [trimmingId, setTrimmingId] = useState<string | null>(null);
  const trimming = current.find((x) => x.id === trimmingId && x.status !== "pending" && x.status !== "rendering") ?? null;
  // Who chose the clips: "… Chosen by AI judge, …" or "… AI judge unavailable (…), so the rules picked".
  const pickedBy = made ? c.job?.steps.find((x) => x.key === "pick_moments")?.detail : null;

  return (
    <Card id="clips-card" title="Vertical clips">
      {!c.transcriber ? (
        <div className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900" data-testid="clips-no-transcriber">
          <p className="font-medium">Clips need speech-to-text for their captions, and none is set up on this computer.</p>
          <p className="mt-1">
            Install whisper.cpp (<code className="text-xs">brew install whisper-cpp</code>), set <code className="text-xs">STUDIO_WHISPER_MODEL</code> to a
            model file such as <code className="text-xs">ggml-base.en.bin</code>, then restart Studio.
          </p>
        </div>
      ) : (
        !made &&
        !running && (
          <p className="text-sm text-muted">
            Picks {CLIP_RULES.minCount} to {CLIP_RULES.maxCount} moments of {CLIP_RULES.minSeconds} to {CLIP_RULES.maxSeconds} seconds that start on a strong line
            and end on a full sentence, framed on the pastor in 9:16 with captions. Captions come from {c.transcriber}.
          </p>
        )
      )}
      {running && c.job && <JobLine job={c.job} />}
      {c.job?.status === "failed" && <Failure job={c.job} retryLabel="Try again" busy={make.isPending} onRetry={() => make.mutate()} />}
      {!made && !running && c.job?.status !== "failed" && (
        <button type="button" className="btn-primary" disabled={disabled || !c.transcriber || make.isPending} onClick={() => make.mutate()} data-testid="make-clips">
          Make clips
        </button>
      )}
      <ErrorNote error={make.error} />
      {made && current.length === 0 && <p className="text-sm text-muted">You removed every clip from this edit.</p>}
      {current.length > 0 && pickedBy && (
        <p className="text-xs text-muted" data-testid="clips-picked-by">
          {pickedBy}
        </p>
      )}
      {current.length > 0 && <ClipGrid clips={current} sermonId={s.id} trimmingId={trimming?.id ?? null} onTrim={setTrimmingId} />}
      {trimming && <ClipTrimEditor key={`${trimming.id}-${trimming.captionRevision}`} clip={trimming} sermon={s} onClose={() => setTrimmingId(null)} />}
      {earlier.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer text-muted hover:text-ink">Clips from an earlier edit ({earlier.length})</summary>
          <div className="mt-3">
            <ClipGrid clips={earlier} sermonId={s.id} readOnly />
          </div>
        </details>
      )}
    </Card>
  );
}

function ClipGrid({
  clips,
  sermonId,
  readOnly = false,
  trimmingId = null,
  onTrim,
}: {
  clips: ClipSummary[];
  sermonId: string;
  readOnly?: boolean;
  trimmingId?: string | null;
  onTrim?: (id: string | null) => void;
}) {
  return (
    <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3" data-testid="clip-grid">
      {clips.map((clip, i) => (
        <ClipCard
          key={clip.id}
          clip={clip}
          index={i}
          sermonId={sermonId}
          readOnly={readOnly}
          trimming={trimmingId === clip.id}
          onTrim={onTrim ? () => onTrim(trimmingId === clip.id ? null : clip.id) : undefined}
        />
      ))}
    </ul>
  );
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40) || "clip";

function ClipCard({
  clip,
  index,
  sermonId,
  readOnly,
  trimming,
  onTrim,
}: {
  clip: ClipSummary;
  index: number;
  sermonId: string;
  readOnly: boolean;
  trimming: boolean;
  onTrim?: () => void;
}) {
  const refresh = useRefresh(sermonId);
  const [confirming, setConfirming] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editingPost, setEditingPost] = useState(false);
  const remove = useMutation({ mutationFn: () => removeClip(clip.id), onSettled: refresh });
  const rendering = clip.status === "pending" || clip.status === "rendering";
  const seconds = Math.round(clip.endSeconds - clip.startSeconds);
  const fileName = `clip-${index + 1}-${slug(clip.title)}.mp4`;

  return (
    <li className="flex flex-col rounded-lg border border-line p-3" data-testid="clip" data-status={clip.status}>
      <div className="relative aspect-[9/16] overflow-hidden rounded-md bg-black">
        {clip.url ? (
          // #t=0.5: the first frame is the fade-in from black; show a picture instead.
          <video key={clip.url} src={`${clip.url}#t=0.5`} controls preload="metadata" playsInline className="size-full object-contain" aria-label={`Clip ${index + 1}: ${clip.title}`} />
        ) : (
          <div className="grid size-full place-items-center text-sm text-white/80">{clip.status === "failed" ? "Didn't render" : "Rendering…"}</div>
        )}
        {rendering && clip.url && (
          <span className="absolute top-2 left-2 rounded-full bg-black/70 px-2 py-0.5 text-xs text-white">Re-rendering with your captions…</span>
        )}
      </div>
      <p className="mt-2 text-sm font-medium text-pretty">{clip.title}</p>
      <p className="text-xs text-muted tabular-nums">
        {seconds} s · {formatTimestamp(clip.startSeconds)} to {formatTimestamp(clip.endSeconds)} in the edit
      </p>
      {clip.reason && <p className="mt-0.5 text-xs text-muted">{clip.reason}</p>}
      {clip.socialCaption && !editingPost && (
        <p className="mt-2 rounded-md bg-canvas px-2 py-1.5 text-xs whitespace-pre-line text-pretty" data-testid="clip-social-caption">
          {clip.socialCaption}
        </p>
      )}
      {clip.status === "failed" && clip.lastError && <p className="mt-1 text-xs text-red-700">{clip.lastError}</p>}
      <div className="mt-3 flex flex-wrap gap-2">
        {clip.url && !rendering && (
          <a className="btn-secondary" href={`${clip.url}?download=${fileName}`} download={fileName} data-testid="clip-download">
            Download
          </a>
        )}
        {!readOnly && !rendering && (
          <button type="button" className="btn-secondary" onClick={() => setEditing((v) => !v)} aria-expanded={editing}>
            {editing ? "Close captions" : "Edit captions"}
          </button>
        )}
        {!readOnly && !rendering && onTrim && (
          <button type="button" className="btn-secondary" onClick={onTrim} aria-expanded={trimming} data-testid="clip-trim">
            {trimming ? "Close trim" : "Trim"}
          </button>
        )}
        {!readOnly && (
          <button type="button" className="btn-secondary" onClick={() => setEditingPost((v) => !v)} aria-expanded={editingPost} data-testid="clip-edit-post">
            {editingPost ? "Close post" : "Edit post"}
          </button>
        )}
        {clip.socialCaption && <CopyButton text={clip.socialCaption} />}
        {confirming ? (
          <span className="flex items-center gap-2 text-sm">
            Remove this clip?
            <button type="button" className="font-medium text-red-700 underline" onClick={() => remove.mutate()} disabled={remove.isPending} data-testid="clip-remove-confirm">
              Remove
            </button>
            <button type="button" className="text-muted underline" onClick={() => setConfirming(false)}>
              Keep
            </button>
          </span>
        ) : (
          <button type="button" className="btn-secondary" onClick={() => setConfirming(true)} data-testid="clip-remove">
            Remove
          </button>
        )}
      </div>
      <ErrorNote error={remove.error} />
      {editingPost && <PostEditor clip={clip} sermonId={sermonId} onSaved={() => setEditingPost(false)} />}
      {editing && <CaptionEditor clip={clip} sermonId={sermonId} onSaved={() => setEditing(false)} />}
    </li>
  );
}

/** Copies the post text for pasting into Instagram, TikTok or Shorts. */
function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="btn-secondary"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        } catch {
          setCopied(false);
        }
      }}
      data-testid="clip-copy-caption"
    >
      <span aria-live="polite">{copied ? "Copied" : "Copy caption"}</span>
    </button>
  );
}

/** The clip's title and social caption. Saving only stores the text: nothing re-renders, nothing is posted. */
function PostEditor({ clip, sermonId, onSaved }: { clip: ClipSummary; sermonId: string; onSaved: () => void }) {
  const refresh = useRefresh(sermonId);
  const [title, setTitle] = useState(clip.title);
  const [caption, setCaption] = useState(clip.socialCaption ?? "");
  const changed = title.trim() !== clip.title || caption.trim() !== (clip.socialCaption ?? "");
  const save = useMutation({
    mutationFn: () => editClipPost(clip.id, { title, socialCaption: caption.trim() || null }),
    onSuccess: onSaved,
    onSettled: refresh,
  });
  return (
    <form
      className="mt-3 space-y-2 border-t border-line pt-3"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
      data-testid="post-editor"
    >
      <div>
        <label htmlFor={`post-title-${clip.id}`} className="field-label">
          Title
        </label>
        <input id={`post-title-${clip.id}`} className="field-input" value={title} maxLength={100} required onChange={(e) => setTitle(e.target.value)} />
      </div>
      <div>
        <label htmlFor={`post-caption-${clip.id}`} className="field-label">
          Caption for the post
        </label>
        <textarea id={`post-caption-${clip.id}`} className="field-input" rows={5} value={caption} maxLength={2200} onChange={(e) => setCaption(e.target.value)} />
      </div>
      <button type="submit" className="btn-primary" disabled={!changed || !title.trim() || save.isPending} data-testid="post-save">
        Save
      </button>
      <ErrorNote error={save.error} />
    </form>
  );
}

function CaptionEditor({ clip, sermonId, onSaved }: { clip: ClipSummary; sermonId: string; onSaved: () => void }) {
  const refresh = useRefresh(sermonId);
  const [texts, setTexts] = useState(clip.captions.map((l) => l.text));
  const changed = texts.some((t, i) => t.trim().toUpperCase() !== clip.captions[i]!.text);
  const save = useMutation({
    mutationFn: () => editCaptions(clip.id, clip.captionRevision, texts),
    onSuccess: onSaved,
    onSettled: refresh,
  });
  return (
    <form
      className="mt-3 border-t border-line pt-3"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
      data-testid="caption-editor"
    >
      <p className="text-xs text-muted">Fix any word, then save. The clip renders again with your captions before you download it.</p>
      <ol className="mt-2 max-h-72 space-y-1.5 overflow-y-auto pr-1">
        {clip.captions.map((l, i) => (
          <li key={`${l.startSeconds}-${i}`} className="flex items-center gap-2">
            <label htmlFor={`cap-${clip.id}-${i}`} className="w-12 shrink-0 text-xs text-muted tabular-nums">
              {formatTimestamp(l.startSeconds)}
            </label>
            <input
              id={`cap-${clip.id}-${i}`}
              className="w-full rounded-md border border-line px-2 py-1 text-sm uppercase focus-visible:outline-2 focus-visible:outline-brand"
              value={texts[i]}
              maxLength={80}
              onChange={(e) => setTexts((prev) => prev.map((t, j) => (j === i ? e.target.value : t)))}
            />
          </li>
        ))}
      </ol>
      <button type="submit" className="btn-primary mt-3" disabled={!changed || save.isPending} data-testid="caption-save">
        Save and re-render
      </button>
      <ErrorNote error={save.error} />
    </form>
  );
}
