import { CLIP_RULES, CLIP_STEPS, clipKeep, displayText, formatClipLength, KEEP_LABELS, redoConfirmLine, redoPlan, sharePackName, type ClipSummary, type SermonDetail, type YouTubeVisibility } from "@studio/shared";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { captionPreviewQuery, editCaptions, editClipPost, makeClips, postClipYouTube, redoClips, removeClip } from "../lib/api";
import { ConfirmDelete } from "./confirm-delete";
import { StylePicker } from "./style-picker";
import type { StudioPlayerHandle } from "./caption-studio-player";
import { LazyCaptionStudioPlayer } from "./style-player";
import { clipTools, redoAvailable, sharePackAvailable } from "../lib/clip-tools";
import { formatTimestamp } from "../lib/format";
import { ClipTrimEditor, LivePreview } from "./clip-trim";
import { PlaybackClock } from "./playback-clock";
import { problemFromNotice, YouTubeConnectPrompt } from "./connect-youtube";
import { ErrorNote, Failure, isRunning, RunningJob, useRefresh } from "./publishing";
import { PostedVideoNote, PostsTo, PublicPostConfirm, usePublicPostConfirm, useYouTubeChoice, YouTubeChoiceFields } from "./youtube-post";
import { CopyButton, Cover, Icon, JobProgress, Tabs } from "./ui";

export type ClipTab = "watch" | "style" | "captions" | "trim" | "post";
export const CLIP_TABS: readonly ClipTab[] = ["watch", "style", "captions", "trim", "post"];

const isRendering = (c: ClipSummary) => c.status === "pending" || c.status === "rendering";
const clipLength = (c: ClipSummary) => formatClipLength(c.endSeconds - c.startSeconds);

/* --------------------------------------------------------------- rail */

/**
 * The clips section of the media rail: Make clips, the job while it runs (with ghost rows where the clips will
 * land, like a generation), then one row per clip.
 */
export function ClipsRail({
  s,
  selectedId,
  onSelect,
}: {
  s: SermonDetail;
  selectedId: string | null;
  onSelect: (clipId: string) => void;
}) {
  const c = s.publishing.clips;
  const refresh = useRefresh(s.id);
  const make = useMutation({ mutationFn: () => makeClips(s.id, s.editRevision), onSettled: refresh });
  // Redo clips (no clip) or Redo this one: confirmed first, nothing changes until the new clips land.
  const [asking, setAsking] = useState<{ clip: ClipSummary | null } | null>(null);
  const redo = useMutation({
    mutationFn: (clipId: string | undefined) => redoClips(s.id, s.editRevision, c.round, clipId),
    onSuccess: () => setAsking(null),
    onSettled: refresh,
  });
  const plan = redoPlan(c.clips, s.editRevision);
  const current = c.clips.filter((x) => x.editRevision === s.editRevision);
  const earlier = c.clips.filter((x) => x.editRevision !== s.editRevision);
  const running = isRunning(c.job);
  const made = c.job?.status === "succeeded";
  const disabled = s.status !== "ready";
  const pickedBy = made ? c.job?.steps.find((x) => x.key === "pick_moments")?.detail : null;
  const canRedo = redoAvailable(s);

  return (
    <section aria-labelledby="clips-heading" data-testid="clips-card" className="space-y-3">
      <div className="flex items-baseline justify-between px-1">
        <h2 id="clips-heading" className="text-sm font-semibold">
          Vertical clips
        </h2>
        <div className="flex items-center gap-2">
          {current.length > 0 && <span className="text-xs text-faint tabular-nums">{current.length} for this edit</span>}
          {canRedo && (
            <button type="button" className="btn-ghost px-2.5 py-1 text-xs" onClick={() => setAsking({ clip: null })} data-testid="redo-clips">
              <Icon name="loop" className="size-3.5" />
              Redo clips
            </button>
          )}
        </div>
      </div>
      {asking && (
        <ConfirmDelete
          title={asking.clip ? "Redo this clip?" : "Redo clips?"}
          confirmLabel={asking.clip ? "Replace this clip" : plan.replace.length ? `Replace ${plan.replace.length === 1 ? "1 clip" : `${plan.replace.length} clips`}` : "Make new clips"}
          pendingLabel="Starting…"
          pending={redo.isPending}
          error={redo.error}
          onConfirm={() => redo.mutate(asking.clip?.id)}
          onClose={() => {
            setAsking(null);
            redo.reset();
          }}
          testId="redo-clips-dialog"
        >
          {asking.clip ? (
            <>
              <p className="font-medium text-ink">Replace “{asking.clip.title}”. Your other clips stay as they are.</p>
              <p>Studio makes one new clip near this moment from the current edit, with new captions, a new title and new post text. Your changes to this clip are replaced.</p>
            </>
          ) : (
            <>
              <p className="font-medium text-ink" data-testid="redo-clips-counts">
                {redoConfirmLine(plan.replace.length, plan.keep.length)}
              </p>
              <p>
                Studio picks new moments from the current edit (the sermon isn't edited again) and writes new captions, titles and post text. Clips on YouTube, scheduled
                there, or changed by you stay as they are.
              </p>
            </>
          )}
          <p>
            {asking.clip
              ? "This clip stays until Studio has picked the new moment and written its text. Then it's replaced, and the new clip renders in its place."
              : "Your clips stay until Studio has picked the new moments and written their text. Then the replaced clips go, and the new ones render in the list."}{" "}
            Replaced clips can't be brought back.
          </p>
        </ConfirmDelete>
      )}

      {!c.transcriber ? (
        <div className="note-warn" data-testid="clips-no-transcriber">
          <p className="font-medium">Clips need speech-to-text for their captions, and none is set up on this computer.</p>
          <p className="mt-1">
            Install whisper.cpp (<code className="kbd">brew install whisper-cpp</code>), set <code className="kbd">STUDIO_WHISPER_MODEL</code> to a model file such as{" "}
            <code className="kbd">ggml-base.en.bin</code>, then restart Studio.
          </p>
        </div>
      ) : (
        !made &&
        !running &&
        c.job?.status !== "failed" && (
          <div className="grain grain-soft relative overflow-hidden rounded-2xl bg-surface p-4 ring-1 ring-line ring-inset">
            <div className="aurora opacity-50" />
            <p className="text-sm text-ink/85 text-pretty">
              Studio picks {CLIP_RULES.minCount} to {CLIP_RULES.maxCount} moments that start on a strong line and end on a full sentence, each as long as its idea needs (up to{" "}
              {formatClipLength(CLIP_RULES.maxSeconds)}), framed on the pastor in 9:16 with captions from {c.transcriber}.
            </p>
            <button type="button" className="btn-create mt-3 w-full" disabled={disabled || make.isPending} onClick={() => make.mutate()} data-testid="make-clips">
              <Icon name="sparkle" />
              Make clips
            </button>
            {disabled && <p className="mt-2 text-xs text-faint">Available once the edit finishes.</p>}
          </div>
        )
      )}

      {running && c.job && (
        <>
          <JobProgress
            title={c.redo ? (c.redo.clipId ? "Redoing a clip" : "Making new clips") : "Making clips"}
            defs={CLIP_STEPS}
            steps={c.job.steps}
            status={c.job.status}
            since={c.job.createdAt}
            attempts={c.job.attempts}
            lastError={c.job.lastError}
            testId="clips-progress"
            footer={
              <p className="text-xs text-muted">
                {c.redo
                  ? "Your clips stay until the new moments and text are ready. Then the replaced clips go and the new ones render here. You can keep working."
                  : "Transcribing takes a few minutes for a full sermon. You can keep working; clips land here as they're made."}
              </p>
            }
          />
          {current.length === 0 && (
            <ul aria-hidden className="space-y-1">
              {[0, 1, 2].map((i) => (
                <GhostRow key={i} seed={`${c.job!.id}-${i}`} />
              ))}
            </ul>
          )}
        </>
      )}
      {c.job?.status === "failed" && (
        <Failure
          job={c.job}
          retryLabel="Try again"
          busy={make.isPending || redo.isPending}
          onRetry={() => (c.redo ? redo.mutate(c.redo.clipId ?? undefined) : make.mutate())}
        />
      )}
      <ErrorNote error={make.error} />
      {!asking && <ErrorNote error={redo.error} />}
      {made && current.length === 0 && <p className="note-muted">You removed every clip from this edit.</p>}

      {current.length > 0 && (
        <ul className="space-y-1" data-testid="clip-grid">
          {current.map((clip, i) => (
            <ClipRow
              key={clip.id}
              clip={clip}
              index={i}
              selected={clip.id === selectedId}
              onSelect={() => onSelect(clip.id)}
              round={c.round}
              onRedo={canRedo ? () => setAsking({ clip }) : undefined}
            />
          ))}
        </ul>
      )}
      {sharePackAvailable(s) && <SharePackDownload s={s} />}
      {current.length > 0 && pickedBy && (
        <p className="px-1 text-xs text-faint" data-testid="clips-picked-by">
          {pickedBy}
        </p>
      )}

      {earlier.length > 0 && (
        <details className="group px-1 text-sm">
          <summary className="cursor-pointer text-muted hover:text-ink">Clips from an earlier edit ({earlier.length})</summary>
          <ul className="mt-2 space-y-1">
            {earlier.map((clip, i) => (
              <ClipRow key={clip.id} clip={clip} index={i} selected={clip.id === selectedId} onSelect={() => onSelect(clip.id)} />
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

/**
 * Download share pack: one zip of this edit's finished clips at full quality, numbered in posting order, with a post
 * guide of their titles and post text, for whoever posts them. A plain link: the browser downloads it as it streams.
 */
function SharePackDownload({ s }: { s: SermonDetail }) {
  const name = `${sharePackName(s.title, s.preachedOn)}.zip`;
  return (
    <div className="space-y-1.5 px-1" data-testid="share-pack">
      <a className="btn-secondary min-h-11 w-full sm:min-h-0" href={`/api/sermons/${s.id}/share-pack.zip`} download={name} data-testid="share-pack-download">
        <Icon name="download" />
        Download share pack
      </a>
      <p className="text-xs text-faint text-pretty">One zip for whoever posts the clips: every finished clip at full quality, in posting order, with a guide of the titles and post text to paste.</p>
    </div>
  );
}

/** A placeholder where a clip will land: a gradient frame with a spinner and skeleton lines. */
function GhostRow({ seed }: { seed: string }) {
  return (
    <li className="flex items-center gap-3 rounded-xl p-2">
      <Cover id={seed} className="grid h-16 w-9 shrink-0 place-items-center rounded-lg opacity-80">
        <span className="size-4 rounded-full border-2 border-white/30 border-t-white motion-safe:animate-spin" />
      </Cover>
      <div className="flex-1 space-y-2">
        <div className="shimmer h-2.5 w-3/4 rounded-full bg-white/10" />
        <div className="shimmer h-2 w-1/3 rounded-full bg-white/[0.07]" />
      </div>
    </li>
  );
}

/**
 * One clip in the rail. Posted, posting and scheduled clips say so; after a redo, a clip it kept because the pastor
 * changed it reads "Kept (edited)" and offers Redo this one (`onRedo`).
 */
function ClipRow({
  clip,
  index,
  selected,
  onSelect,
  round,
  onRedo,
}: {
  clip: ClipSummary;
  index: number;
  selected: boolean;
  onSelect: () => void;
  round?: number;
  onRedo?: () => void;
}) {
  const rendering = isRendering(clip);
  const keep = clipKeep(clip);
  const keptEdited = keep === "edited" && round != null && clip.round < round;
  const label = keep && (keep !== "edited" || keptEdited) ? KEEP_LABELS[keep] : null;
  return (
    <li data-testid="clip" data-status={clip.status} data-keep={label ? keep : undefined}>
      <button
        type="button"
        onClick={onSelect}
        aria-current={selected ? "true" : undefined}
        className={`group flex w-full items-center gap-3 rounded-xl p-2 text-left transition-colors duration-150 ${selected ? "bg-white/[0.09] ring-1 ring-line-strong ring-inset" : "hover:bg-white/[0.05]"}`}
      >
        <span className="relative h-16 w-9 shrink-0 overflow-hidden rounded-lg bg-black ring-1 ring-line">
          {clip.url ? (
            <video src={`${clip.url}#t=0.5`} preload="metadata" muted playsInline tabIndex={-1} className="size-full object-cover" aria-hidden />
          ) : (
            <Cover id={clip.id} className="size-full" />
          )}
          {rendering && (
            <span className="shimmer absolute inset-0 grid place-items-center bg-black/45">
              <span className="size-3.5 rounded-full border-2 border-white/30 border-t-white motion-safe:animate-spin" />
            </span>
          )}
        </span>
        <span className="min-w-0 flex-1">
          <span className="line-clamp-2 text-sm font-medium text-pretty">{clip.title}</span>
          <span className="mt-0.5 block font-mono text-xs text-faint">
            {String(index + 1).padStart(2, "0")} · {clipLength(clip)}
            {rendering && <span className="text-brand"> · rendering</span>}
            {clip.status === "failed" && <span className="text-danger"> · didn't render</span>}
          </span>
          {label && (
            <span className="mt-1 inline-flex rounded-full bg-white/[0.07] px-2 py-0.5 text-[11px] font-medium text-muted ring-1 ring-line ring-inset" data-testid="clip-keep">
              {label}
            </span>
          )}
        </span>
      </button>
      {keptEdited && onRedo && (
        <button type="button" className="btn-ghost mb-1 ml-12 px-2 py-0.5 text-xs" onClick={onRedo} data-testid="clip-redo-one">
          <Icon name="loop" className="size-3" />
          Redo this one
        </button>
      )}
    </li>
  );
}

/* ---------------------------------------------------------- workspace */

/** One clip on the stage, with its tools: watch it, fix its captions against the frame, trim it, write its post. */
export function ClipWorkspace({
  clip,
  sermon,
  index,
  count,
  tab,
  onTab,
  onStep,
  onRemoved,
  youtubeNotice,
}: {
  clip: ClipSummary;
  sermon: SermonDetail;
  index: number;
  count: number;
  tab: ClipTab;
  /** `?youtube=` after Google's sign-in sent the pastor back to this clip. */
  youtubeNotice?: string;
  onTab: (t: ClipTab) => void;
  onStep: (dir: -1 | 1) => void;
  onRemoved: () => void;
}) {
  const { readOnly, canEdit } = clipTools(clip, sermon);
  const effective: ClipTab = canEdit || tab === "watch" || (tab === "post" && !readOnly) ? tab : "watch";

  return (
    <div className="space-y-5" data-testid="clip-workspace" data-clip={clip.id}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs
          label="Clip tools"
          compact
          value={effective}
          onChange={onTab}
          options={[
            { value: "watch", label: "Watch", icon: "play" },
            ...(canEdit
              ? ([
                  { value: "style", label: "Style", icon: "sliders", testId: "clip-tab-style" },
                  { value: "captions", label: "Captions", icon: "captions", testId: "clip-tab-captions" },
                  { value: "trim", label: "Trim", icon: "scissors", testId: "clip-trim" },
                ] as const)
              : []),
            ...(!readOnly ? ([{ value: "post", label: "Post", icon: "pen", testId: "clip-edit-post" }] as const) : []),
          ]}
        />
        <div className="flex items-center gap-1">
          <span className="mr-2 font-mono text-xs text-faint">
            {index + 1} / {count}
          </span>
          <button type="button" className="btn-ghost size-9 p-0" onClick={() => onStep(-1)} disabled={count < 2} aria-label="Previous clip">
            <Icon name="chevronLeft" />
          </button>
          <button type="button" className="btn-ghost size-9 p-0" onClick={() => onStep(1)} disabled={count < 2} aria-label="Next clip">
            <Icon name="chevronLeft" className="size-4 rotate-180" />
          </button>
        </div>
      </div>

      {effective === "watch" && <ClipWatch clip={clip} index={index} sermonId={sermon.id} readOnly={readOnly} onTab={onTab} canEdit={canEdit} onRemoved={onRemoved} />}
      {effective === "style" && <StylePicker key={`${clip.id}-${clip.captionRevision}`} clip={clip} sermon={sermon} onSaved={() => onTab("watch")} />}
      {effective === "captions" && <CaptionStudio key={`${clip.id}-${clip.captionRevision}`} clip={clip} sermon={sermon} onSaved={() => onTab("watch")} />}
      {effective === "trim" && <ClipTrimEditor key={`${clip.id}-${clip.captionRevision}`} clip={clip} sermon={sermon} onClose={() => onTab("watch")} />}
      {effective === "post" && <PostEditor key={clip.id} clip={clip} sermon={sermon} youtubeNotice={youtubeNotice} onSaved={() => onTab("watch")} />}
    </div>
  );
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40) || "clip";

function ClipWatch({
  clip,
  index,
  sermonId,
  readOnly,
  canEdit,
  onTab,
  onRemoved,
}: {
  clip: ClipSummary;
  index: number;
  sermonId: string;
  readOnly: boolean;
  canEdit: boolean;
  onTab: (t: ClipTab) => void;
  onRemoved: () => void;
}) {
  const refresh = useRefresh(sermonId);
  const [confirming, setConfirming] = useState(false);
  const remove = useMutation({
    mutationFn: () => removeClip(clip.id),
    onSuccess: onRemoved,
    onSettled: refresh,
  });
  const rendering = isRendering(clip);
  const fileName = `clip-${index + 1}-${slug(clip.title)}.mp4`;

  return (
    <div className="grid gap-6 lg:grid-cols-[auto_minmax(0,1fr)]">
      <div className="relative mx-auto aspect-[9/16] h-[min(68vh,640px)] overflow-hidden rounded-2xl bg-black shadow-2xl ring-1 ring-line">
        {clip.url ? (
          // #t=0.5: the first frame is the fade-in from black; show a picture instead.
          <video key={clip.url} src={`${clip.url}#t=0.5`} controls preload="metadata" playsInline className="size-full object-contain" aria-label={`Clip ${index + 1}: ${clip.title}`} />
        ) : (
          <Cover id={clip.id} className={`grid size-full place-items-center ${rendering ? "shimmer" : ""}`}>
            <div className="text-center">
              {rendering && <span className="mx-auto block size-8 rounded-full border-2 border-white/30 border-t-white motion-safe:animate-spin" />}
              <p className="mt-3 text-sm font-medium">{clip.status === "failed" ? "Didn't render" : "Rendering the clip…"}</p>
              {rendering && <p className="mt-1 text-xs text-white/70">{clip.endSeconds - clip.startSeconds > 75 ? "Usually a few minutes" : "Usually under a minute"}</p>}
            </div>
          </Cover>
        )}
        {rendering && clip.url && (
          <span className="shimmer absolute top-3 left-3 rounded-full bg-black/70 px-3 py-1 text-xs text-white backdrop-blur-sm" aria-live="polite">
            Re-rendering with your changes…
          </span>
        )}
      </div>

      <div className="min-w-0 space-y-5">
        <div>
          <p className="font-mono text-xs text-faint">
            Clip {String(index + 1).padStart(2, "0")} · {clipLength(clip)} · {formatTimestamp(clip.startSeconds)} to {formatTimestamp(clip.endSeconds)} in the edit
          </p>
          <h2 className="mt-1.5 text-2xl font-semibold tracking-tight text-balance">{clip.title}</h2>
          {clip.reason && <p className="mt-2 text-sm text-muted text-pretty">{clip.reason}</p>}
          {readOnly && <p className="note-muted mt-3">From an earlier edit of this sermon. Download it, or make clips again for the current edit.</p>}
          {clip.status === "failed" && (
            <p className="note-danger mt-3">
              {clip.lastError}
              {canEdit && <span className="mt-1 block">Change a caption or the trim and save to render it again.</span>}
            </p>
          )}
        </div>

        <div className="flex flex-wrap gap-2">
          {clip.url && !rendering && (
            <a className="btn-primary" href={`${clip.url}?download=${fileName}`} download={fileName} data-testid="clip-download">
              <Icon name="download" />
              Download
            </a>
          )}
          {canEdit && (
            <>
              <button type="button" className="btn-secondary" onClick={() => onTab("style")} data-testid="clip-style">
                <Icon name="sliders" />
                Caption style
              </button>
              <button type="button" className="btn-secondary" onClick={() => onTab("captions")}>
                <Icon name="captions" />
                Edit captions
              </button>
              <button type="button" className="btn-secondary" onClick={() => onTab("trim")}>
                <Icon name="scissors" />
                Trim
              </button>
            </>
          )}
        </div>

        {clip.socialCaption && (
          <div className="panel p-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-medium tracking-wide text-faint uppercase">Post caption</h3>
              <div className="flex gap-1">
                <CopyButton text={clip.socialCaption} />
                {!readOnly && (
                  <button type="button" className="btn-ghost px-2.5 py-1 text-xs" onClick={() => onTab("post")}>
                    Edit
                  </button>
                )}
              </div>
            </div>
            <p className="mt-2 text-sm whitespace-pre-line text-pretty" data-testid="clip-social-caption">
              {clip.socialCaption}
            </p>
          </div>
        )}

        <div className="border-t border-line pt-4">
          {confirming ? (
            <span className="flex flex-wrap items-center gap-3 text-sm">
              Remove this clip? It can't be brought back.
              <button type="button" className="font-medium text-danger underline underline-offset-2" onClick={() => remove.mutate()} disabled={remove.isPending} data-testid="clip-remove-confirm">
                Remove
              </button>
              <button type="button" className="text-muted underline underline-offset-2" onClick={() => setConfirming(false)}>
                Keep
              </button>
            </span>
          ) : (
            <button type="button" className="btn-ghost -ml-3" onClick={() => setConfirming(true)} data-testid="clip-remove">
              <Icon name="trash" />
              Remove clip
            </button>
          )}
          <ErrorNote error={remove.error} />
        </div>
      </div>
    </div>
  );
}


/**
 * The clip's post: its title and description (the social caption). Save only stores the text. Post to YouTube
 * saves it and posts this render as he chose (Private by default, or on a Publish on time); before YouTube is
 * connected the inline prompt takes its place.
 */
function PostEditor({ clip, sermon, youtubeNotice, onSaved }: { clip: ClipSummary; sermon: SermonDetail; youtubeNotice?: string; onSaved: () => void }) {
  const refresh = useRefresh(sermon.id);
  const yt = sermon.publishing.youtube;
  const [title, setTitle] = useState(clip.title);
  const [caption, setCaption] = useState(clip.socialCaption ?? "");
  const changed = title.trim() !== clip.title || caption.trim() !== (clip.socialCaption ?? "");
  const save = useMutation({
    mutationFn: () => editClipPost(clip.id, { title, socialCaption: caption.trim() || null }),
    onSuccess: onSaved,
    onSettled: refresh,
  });
  const choice = useYouTubeChoice();
  const confirm = usePublicPostConfirm(yt.account, choice.choice);
  const post = useMutation({
    mutationFn: (confirmedPublic: boolean = false) =>
      postClipYouTube(clip.id, { captionRevision: clip.captionRevision, title, description: caption, ...pick(choice.choice), confirmedPublic }),
    onSuccess: confirm.cancel,
    onError: (err) => err.message === confirm.line && confirm.ask(),
    onSettled: refresh,
  });
  const job = clip.youtubeJob;
  // The job for an earlier render (a caption fix or trim since) is history, not this render's state.
  const current = job && clip.youtube == null ? job : null;
  const posting = isRunning(current) || post.isPending;
  const ready = clip.status === "ready";
  return (
    <div className="grid gap-6 lg:grid-cols-[auto_minmax(0,1fr)]">
      <div className="relative mx-auto aspect-[9/16] h-[min(60vh,520px)] overflow-hidden rounded-2xl bg-black ring-1 ring-line">
        {clip.url ? (
          <video src={`${clip.url}#t=0.5`} controls preload="metadata" playsInline className="size-full object-contain" aria-label={`Preview of ${clip.title}`} />
        ) : (
          <Cover id={clip.id} className="size-full" />
        )}
      </div>
      <form
        className="panel max-w-2xl space-y-4 p-5"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
        data-testid="post-editor"
      >
        <div>
          <h2 className="font-semibold">The post</h2>
          <p className="mt-0.5 text-sm text-muted">Written by AI from the sermon. Change anything before you post. The description is also what you paste into Instagram or TikTok.</p>
        </div>
        <div>
          <label htmlFor={`post-title-${clip.id}`} className="field-label">
            Title
          </label>
          <input id={`post-title-${clip.id}`} className="field-input" value={title} maxLength={100} required onChange={(e) => setTitle(e.target.value)} />
        </div>
        <div>
          <div className="flex items-baseline justify-between">
            <label htmlFor={`post-caption-${clip.id}`} className="field-label">
              Description
            </label>
            <span className="font-mono text-xs text-faint">{caption.length} / 2200</span>
          </div>
          <textarea id={`post-caption-${clip.id}`} className="field-input" rows={7} value={caption} maxLength={2200} onChange={(e) => setCaption(e.target.value)} />
        </div>

        <div className="space-y-3 border-t border-line pt-4" data-testid="clip-youtube">
          {youtubeNotice === "connected" && yt.account && <p className="note-ok">YouTube connected.</p>}
          {!yt.account ? (
            <YouTubeConnectPrompt
              youtube={{ ...yt, problem: yt.problem ?? problemFromNotice(youtubeNotice) }}
              churchId={sermon.churchId}
              returnTo={`/sermons/${sermon.id}?clip=${clip.id}&tab=post`}
              what="this clip"
            />
          ) : clip.youtube ? (
            <PostedVideoNote video={clip.youtube} testId="clip-on-youtube" />
          ) : (
            <>
              {isRunning(current) && current && <RunningJob job={current} />}
              {current?.status === "failed" && <Failure job={current} retryLabel="Try again" busy={post.isPending} onRetry={() => post.mutate(false)} />}
              {!isRunning(current) && current?.status !== "failed" && (
                <>
                  <YouTubeChoiceFields state={choice} disabled={posting} />
                  {confirm.showing ? (
                    <PublicPostConfirm line={confirm.line} busy={post.isPending} onPost={() => post.mutate(true)} onCancel={confirm.cancel} />
                  ) : (
                    <button
                      type="button"
                      className="btn-primary"
                      disabled={!ready || posting || !title.trim() || choice.choice.problem != null}
                      onClick={() => (confirm.shouldAsk() ? confirm.ask() : post.mutate(false))}
                      data-testid="clip-post-youtube"
                    >
                      <Icon name="send" className="size-3.5" />
                      Post to YouTube
                    </button>
                  )}
                </>
              )}
              {!ready && <p className="text-xs text-muted">The clip is still rendering. You can post it when it's done.</p>}
              <p className="text-xs text-muted">
                <PostsTo account={yt.account} testId="clip-posts-to" />
              </p>
              <p className="text-xs text-faint">YouTube picks the thumbnail for clips: it doesn't take a custom one for Shorts.</p>
            </>
          )}
          <ErrorNote error={post.error?.message === confirm.line ? null : post.error} />
        </div>

        <div className="flex gap-2">
          <button type="submit" className="btn-secondary" disabled={!changed || !title.trim() || save.isPending} data-testid="post-save">
            {save.isPending ? "Saving…" : "Save text"}
          </button>
          <button type="button" className="btn-ghost" onClick={onSaved}>
            Cancel
          </button>
        </div>
        <ErrorNote error={save.error} />
      </form>
    </div>
  );
}

const pick = ({ visibility, publishAt }: { visibility: YouTubeVisibility; publishAt: string | null }) => ({ visibility, publishAt });

/* ------------------------------------------------------- caption studio */

/** The caption editor's frame height (9:16). */
const STUDIO_HEIGHT = 560;

/**
 * Captions edited against the frame they will be drawn on: the clip in its own caption style, placement and branding
 * (the same Remotion layer the render draws), showing what you type as you type it, in the case you type it. Focusing
 * a line jumps the frame to that line; playing highlights the line on screen. A strip of caption blocks under the
 * frame is the clip's caption timeline.
 */
export function CaptionStudio({ clip, sermon, onSaved }: { clip: ClipSummary; sermon: SermonDetail; onSaved: () => void }) {
  const refresh = useRefresh(sermon.id);
  const [texts, setTexts] = useState(clip.captions.map((l) => l.text));
  // Exactly as the server stores it: "bryan" to "Bryan" is a change.
  const isEdited = (i: number) => displayText(texts[i]!) !== clip.captions[i]!.text;
  const changedCount = clip.captions.filter((_, i) => isEdited(i)).length;
  const save = useMutation({
    mutationFn: () => editCaptions(clip.id, clip.captionRevision, texts),
    onSuccess: onSaved,
    onSettled: refresh,
  });
  // The frame plays the clip's own look (style, placement, branding) as the render draws it, with the lines as typed.
  // Until the clip's first render there is no plain clip to draw on: the master plays with a plain overlay instead.
  const preview = useQuery(captionPreviewQuery(clip.id, clip.captionRevision));
  const styled = !preview.error;
  const lines = useMemo(() => clip.captions.map((l, i) => ({ ...l, text: displayText(texts[i]!) })).filter((l) => l.text), [clip.captions, texts]);

  const player = useRef<StudioPlayerHandle>(null);
  const video = useRef<HTMLVideoElement>(null);
  const inputs = useRef<(HTMLInputElement | null)[]>([]);
  const list = useRef<HTMLOListElement>(null);
  // Open on the first caption's frame, so the caption shows from the start. Times are from the clip start.
  const opening = clip.captions[0] ? clip.captions[0].startSeconds + 0.15 : 0;
  const [rel, setRel] = useState(opening);
  const [playing, setPlaying] = useState(false);
  const length = clip.endSeconds - clip.startSeconds;
  const active = clip.captions.findIndex((l) => rel >= l.startSeconds && rel < l.endSeconds);
  const overlay = active >= 0 ? displayText(texts[active]!) || null : null;

  // The plain fallback: follow the master every frame while playing and loop the clip's range.
  useEffect(() => {
    if (styled || !playing) return;
    let raf = 0;
    const tick = () => {
      const v = video.current;
      if (v) {
        if (v.currentTime >= clip.endSeconds) v.currentTime = clip.startSeconds;
        setRel(v.currentTime - clip.startSeconds);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [styled, playing, clip.startSeconds, clip.endSeconds]);

  // Keep the line on screen visible in the list while playing, without stealing focus.
  useEffect(() => {
    if (!playing || active < 0) return;
    const row = list.current?.children[active] as HTMLElement | undefined;
    row?.scrollIntoView({ block: "nearest" });
  }, [active, playing]);

  const seekTo = (t: number) => {
    if (styled) player.current?.seek(t);
    else if (video.current) video.current.currentTime = clip.startSeconds + t;
    setRel(t);
  };
  const pause = () => (styled ? player.current?.pause() : video.current?.pause());
  const showLine = (i: number) => {
    pause();
    const l = clip.captions[i]!;
    // A little after the line starts, so the frame is the one the caption first appears on.
    seekTo(l.startSeconds + Math.min(0.15, (l.endSeconds - l.startSeconds) / 2));
  };
  const togglePlay = () => {
    if (playing) return pause();
    if (styled) return player.current?.play();
    const v = video.current;
    if (!v) return;
    if (v.currentTime < clip.startSeconds || v.currentTime >= clip.endSeconds - 0.05) v.currentTime = clip.startSeconds;
    void v.play().catch(() => setPlaying(false));
  };
  const focusActive = () => active >= 0 && inputs.current[active]?.focus();

  if (!sermon.masterUrl) return null;

  return (
    <form
      className="grid gap-6 lg:grid-cols-[auto_minmax(0,1fr)]"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
      data-testid="caption-editor"
    >
      <div className="mx-auto w-fit space-y-3">
        {styled ? (
          // Clicking the frame edits the line on screen.
          <div
            className="relative cursor-text overflow-hidden rounded-2xl bg-black shadow-2xl ring-1 ring-line"
            style={{ width: STUDIO_HEIGHT * (9 / 16), height: STUDIO_HEIGHT }}
            onClick={focusActive}
            data-testid="caption-studio-frame"
          >
            {preview.data ? (
              <LazyCaptionStudioPlayer
                ref={player}
                preview={preview.data}
                lines={lines}
                start={opening}
                onTime={setRel}
                onPlaying={setPlaying}
                label={`Preview of ${clip.title} with its captions`}
              />
            ) : (
              <div className="shimmer size-full bg-white/[0.04]" aria-hidden />
            )}
          </div>
        ) : (
          <LivePreview
            clip={clip}
            src={sermon.masterUrl}
            videoRef={video}
            caption={overlay}
            onPlaying={setPlaying}
            onTime={(t) => setRel(t - clip.startSeconds)}
            start={clip.startSeconds + opening}
            height={STUDIO_HEIGHT}
            onCaptionClick={focusActive}
            hint={false}
          />
        )}
        <div className="flex items-center gap-3">
          <button type="button" className="grid size-10 place-items-center rounded-full bg-cream text-canvas transition-transform duration-150 active:scale-95" onClick={togglePlay} aria-label={playing ? "Pause" : "Play"} data-testid="captions-play">
            <Icon name={playing ? "pause" : "play"} className={`size-4 ${playing ? "" : "translate-x-px"}`} />
          </button>
          <PlaybackClock seconds={rel} total={length} />
        </div>
        {/* The caption timeline: one block per line across the clip. */}
        <div className="relative h-8 w-full overflow-hidden rounded-lg bg-white/[0.05] ring-1 ring-line ring-inset" data-testid="caption-strip">
          {clip.captions.map((l, i) => (
            <button
              key={`${l.startSeconds}-${i}`}
              type="button"
              tabIndex={-1}
              aria-label={`Show caption ${i + 1}`}
              onClick={() => {
                showLine(i);
                inputs.current[i]?.focus();
              }}
              className={`absolute inset-y-1 rounded-[4px] transition-colors duration-150 ${i === active ? "bg-ember" : isEdited(i) ? "bg-brand/50" : "bg-white/20 hover:bg-white/35"}`}
              style={{ left: `calc(${(l.startSeconds / length) * 100}% + 1px)`, width: `calc(${((l.endSeconds - l.startSeconds) / length) * 100}% - 2px)` }}
            />
          ))}
          <span aria-hidden className="pointer-events-none absolute inset-y-0 w-0.5 bg-white" style={{ left: `${Math.min(Math.max(rel / length, 0), 1) * 100}%` }} />
        </div>
      </div>

      <div className="flex min-h-0 min-w-0 flex-col">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h2 className="font-semibold">Captions</h2>
            <p className="mt-0.5 text-sm text-muted text-pretty">
              Click a line to see its frame. The frame shows your text as you type. Click the caption on the frame to edit that line.
            </p>
          </div>
        </div>
        <ol ref={list} className="mt-4 max-h-[min(56vh,520px)] space-y-1 overflow-y-auto pr-1">
          {clip.captions.map((l, i) => {
            const edited = isEdited(i);
            const on = i === active;
            return (
              <li
                key={`${l.startSeconds}-${i}`}
                className={`flex items-center gap-3 rounded-xl px-2 py-1.5 transition-colors duration-150 ${on ? "bg-white/[0.08] ring-1 ring-line-strong ring-inset" : ""}`}
              >
                <button type="button" onClick={() => showLine(i)} className={`w-12 shrink-0 text-left font-mono text-xs tabular-nums ${on ? "text-brand" : "text-faint hover:text-ink"}`} aria-label={`Show caption ${i + 1} at ${formatTimestamp(l.startSeconds)}`}>
                  {formatTimestamp(l.startSeconds)}
                </button>
                <label htmlFor={`cap-${clip.id}-${i}`} className="sr-only">
                  Caption {i + 1}
                </label>
                <input
                  ref={(el) => {
                    inputs.current[i] = el;
                  }}
                  id={`cap-${clip.id}-${i}`}
                  className={`w-full rounded-lg bg-white/[0.04] px-3 py-2 text-sm font-semibold ring-1 ring-inset focus-visible:bg-white/[0.08] focus-visible:outline-2 focus-visible:outline-brand ${edited ? "ring-brand/50" : "ring-line"}`}
                  value={texts[i]}
                  maxLength={80}
                  onFocus={() => showLine(i)}
                  onChange={(e) => setTexts((prev) => prev.map((t, j) => (j === i ? e.target.value : t)))}
                  onKeyDown={(e) => {
                    if (e.key === "ArrowDown" || (e.key === "Enter" && !e.metaKey && !e.ctrlKey)) {
                      e.preventDefault();
                      inputs.current[i + 1]?.focus();
                    } else if (e.key === "ArrowUp") {
                      e.preventDefault();
                      inputs.current[i - 1]?.focus();
                    } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                      e.preventDefault();
                      if (changedCount > 0) save.mutate();
                    }
                  }}
                />
                {edited && (
                  <button
                    type="button"
                    className="btn-ghost shrink-0 px-2 py-1 text-xs"
                    onClick={() => setTexts((prev) => prev.map((t, j) => (j === i ? l.text : t)))}
                    aria-label={`Undo the change to caption ${i + 1}`}
                  >
                    Undo
                  </button>
                )}
              </li>
            );
          })}
        </ol>
        <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-line pt-4">
          <button type="submit" className="btn-primary" disabled={changedCount === 0 || save.isPending} data-testid="caption-save">
            {save.isPending ? "Saving…" : "Save and re-render"}
          </button>
          <button type="button" className="btn-ghost" onClick={onSaved}>
            Cancel
          </button>
          <p className="text-xs text-faint">
            {changedCount > 0 ? `${changedCount} ${changedCount === 1 ? "line" : "lines"} changed. ` : ""}
            The clip renders again with your captions. <span className="kbd">↑</span> <span className="kbd">↓</span> move between lines.
          </p>
        </div>
        <ErrorNote error={save.error} />
      </div>
    </form>
  );
}

/** Clips of the current edit first, then earlier ones: the order the rail lists them. */
export function orderedClips(s: SermonDetail): ClipSummary[] {
  const all = s.publishing.clips.clips;
  return [...all.filter((c) => c.editRevision === s.editRevision), ...all.filter((c) => c.editRevision !== s.editRevision)];
}

export function useOrderedClips(s: SermonDetail) {
  return useMemo(() => orderedClips(s), [s]);
}
