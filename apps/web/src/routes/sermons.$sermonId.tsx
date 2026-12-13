import { EDIT_RULES, EDIT_STEPS, type SermonDetail } from "@studio/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { AiUsageCard, Publishing } from "../components/publishing";
import { CLIP_TABS, type ClipTab, ClipWorkspace, ClipsRail, useOrderedClips } from "../components/clips";
import { SermonReview } from "../components/sermon-review";
import { SermonStatusBadge } from "../components/status";
import { Cover, Icon, JobProgress, Tabs } from "../components/ui";
import { ConfirmDelete, plural, quotedEnd } from "../components/confirm-delete";
import { deleteSermon, overviewQuery, sermonQuery, startEdit } from "../lib/api";
import { formatDuration, formatPreachedOn, formatTimestamp, missingClipsNote } from "../lib/format";

type SermonTab = "watch" | "review" | "publish" | "details";
const SERMON_TABS: readonly SermonTab[] = ["watch", "review", "publish", "details"];

interface SermonSearch {
  /** `?youtube=connected|cancelled|failed|expired`: how Google's sign-in sent the pastor back. */
  youtube?: string;
  /** What is on the stage: the sermon (default) or one clip, by id. */
  clip?: string;
  /** The tool open under the stage. */
  tab?: string;
}

export const Route = createFileRoute("/sermons/$sermonId")({
  validateSearch: (search: Record<string, unknown>): SermonSearch => ({
    ...(typeof search.youtube === "string" ? { youtube: search.youtube } : {}),
    ...(typeof search.clip === "string" ? { clip: search.clip } : {}),
    ...(typeof search.tab === "string" ? { tab: search.tab } : {}),
  }),
  loader: ({ context, params }) => context.queryClient.ensureQueryData(sermonQuery(params.sermonId)),
  component: SermonPage,
  errorComponent: ({ error }) => (
    <div className="mx-auto max-w-4xl px-4 py-8 sm:px-8">
      <Link to="/" className="text-sm text-muted hover:text-ink">
        ← Sermons
      </Link>
      <p className="mt-4 font-medium">Can't load this sermon.</p>
      <p className="text-sm text-muted">{error instanceof Error ? error.message : String(error)}</p>
    </div>
  ),
});

function SermonPage() {
  const { sermonId } = Route.useParams();
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const { data: s } = useQuery({ ...sermonQuery(sermonId), initialData: Route.useLoaderData() });
  const queryClient = useQueryClient();
  const edit = useMutation({
    mutationFn: (times?: { startSeconds: number; endSeconds: number }) => startEdit(s.id, { baseRevision: s.editRevision, ...times }),
    onSuccess: () => go({ tab: undefined }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: sermonQuery(s.id).queryKey }),
  });
  const clips = useOrderedClips(s);
  const clipIndex = search.clip ? clips.findIndex((c) => c.id === search.clip) : -1;
  const clip = clipIndex >= 0 ? clips[clipIndex]! : null;
  const editing = s.status === "processing";

  function go(next: { clip?: string | null; tab?: string }) {
    navigate({
      search: (prev) => {
        // Google's `?youtube=` note is for the page it returned to: moving on drops it.
        const { youtube: _note, ...rest } = prev;
        const out: SermonSearch = { ...rest, tab: next.tab };
        if (next.clip !== undefined) out.clip = next.clip ?? undefined;
        if (!out.clip) delete out.clip;
        if (!out.tab) delete out.tab;
        return out;
      },
      replace: true,
      resetScroll: false,
    });
  }

  return (
    <div className="mx-auto max-w-[1500px] px-4 py-5 sm:px-6 lg:px-8">
      <Header s={s} editing={editing} pending={edit.isPending} onEdit={() => edit.mutate(undefined)} />
      {edit.error && (
        <p role="alert" className="note-danger mt-4">
          {edit.error.message}
        </p>
      )}

      <div className="mt-6 grid gap-6 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="min-w-0">
          {clip ? (
            <ClipWorkspace
              clip={clip}
              sermon={s}
              index={clipIndex}
              count={clips.length}
              tab={(CLIP_TABS as readonly string[]).includes(search.tab ?? "") ? (search.tab as ClipTab) : "watch"}
              onTab={(tab) => go({ tab: tab === "watch" ? undefined : tab })}
              onStep={(dir) => go({ clip: clips[(clipIndex + dir + clips.length) % clips.length]!.id, tab: search.tab })}
              onRemoved={() => go({ clip: clips[clipIndex + 1]?.id ?? clips[clipIndex - 1]?.id ?? null, tab: undefined })}
              youtubeNotice={search.youtube}
            />
          ) : (
            <SermonStage
              s={s}
              tab={(SERMON_TABS as readonly string[]).includes(search.tab ?? "") ? (search.tab as SermonTab) : "watch"}
              onTab={(tab) => go({ tab: tab === "watch" ? undefined : tab })}
              youtubeNotice={search.youtube}
              rendering={edit.isPending}
              onEdit={(times) => edit.mutate(times)}
            />
          )}
        </div>

        <aside aria-label="Sermon and clips" className="space-y-6 xl:sticky xl:top-5 xl:max-h-[calc(100dvh-2.5rem)] xl:self-start xl:overflow-y-auto xl:pr-1">
          <SermonRailItem s={s} selected={!clip} onSelect={() => go({ clip: null, tab: undefined })} />
          {s.masterUrl && <ClipsRail s={s} selectedId={clip?.id ?? null} onSelect={(id) => go({ clip: id, tab: undefined })} />}
        </aside>
      </div>
    </div>
  );
}

function Header({ s, editing, pending, onEdit }: { s: SermonDetail; editing: boolean; pending: boolean; onEdit: () => void }) {
  const note = missingClipsNote(s.opening != null, s.closing != null);
  return (
    <header className="flex flex-wrap items-center gap-4">
      <Link to="/" className="btn-ghost size-9 shrink-0 p-0" aria-label="Back to sermons">
        <Icon name="chevronLeft" />
      </Link>
      <Cover id={s.id} className="size-12 shrink-0 rounded-xl" />
      <div className="min-w-0 flex-1 basis-56">
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="truncate text-xl font-semibold tracking-tight">{s.title}</h1>
          <SermonStatusBadge status={s.status} />
        </div>
        <p className="mt-0.5 text-sm text-muted tabular-nums">
          {formatPreachedOn(s.preachedOn)} · recording {formatDuration(s.rawDurationSeconds)}
          {s.durationSeconds != null && <> · edited {formatDuration(s.durationSeconds)}</>}
          {note && <span className="text-faint"> · {note}</span>}
        </p>
      </div>
      {!editing && (
        <button type="button" className={s.masterUrl ? "btn-ghost" : "btn-create"} disabled={pending} onClick={onEdit} data-testid="edit-sermon">
          <Icon name="sparkle" />
          {s.masterUrl ? "Edit again from scratch" : "Edit sermon"}
        </button>
      )}
    </header>
  );
}

/** The sermon's entry in the rail: the edited master, or where it will be while the first edit runs. */
function SermonRailItem({ s, selected, onSelect }: { s: SermonDetail; selected: boolean; onSelect: () => void }) {
  const editing = s.status === "processing";
  return (
    <section aria-labelledby="rail-sermon" className="space-y-3">
      <h2 id="rail-sermon" className="px-1 text-sm font-semibold">
        Sermon
      </h2>
      <button
        type="button"
        onClick={onSelect}
        aria-current={selected ? "true" : undefined}
        className={`group flex w-full items-center gap-3 rounded-xl p-2 text-left transition-colors duration-150 ${selected ? "bg-white/[0.09] ring-1 ring-line-strong ring-inset" : "hover:bg-white/[0.05]"}`}
        data-testid="rail-sermon"
      >
        <span className="relative aspect-video w-28 shrink-0 overflow-hidden rounded-lg bg-black ring-1 ring-line">
          {s.masterUrl ? (
            <video src={`${s.masterUrl}#t=40`} preload="metadata" muted playsInline tabIndex={-1} aria-hidden className="size-full object-cover" />
          ) : (
            <Cover id={s.id} className={`size-full ${editing ? "shimmer" : ""}`} />
          )}
          {editing && (
            <span className="absolute inset-0 grid place-items-center bg-black/40">
              <span className="size-4 rounded-full border-2 border-white/30 border-t-white motion-safe:animate-spin" />
            </span>
          )}
        </span>
        <span className="min-w-0">
          <span className="block text-sm font-medium">Edited sermon</span>
          <span className="mt-0.5 block font-mono text-xs text-faint">
            {editing ? "editing…" : s.durationSeconds != null ? formatTimestamp(s.durationSeconds) : "not edited yet"}
          </span>
        </span>
      </button>
    </section>
  );
}

function SermonStage({
  s,
  tab,
  onTab,
  youtubeNotice,
  rendering,
  onEdit,
}: {
  s: SermonDetail;
  tab: SermonTab;
  onTab: (t: SermonTab) => void;
  youtubeNotice?: string;
  rendering: boolean;
  onEdit: (times?: { startSeconds: number; endSeconds: number }) => void;
}) {
  const job = s.editJob;
  const editing = s.status === "processing";
  // An edit can be marked as running before its job row is visible: show it as waiting rather than offering a new one.
  const shown = job ?? (editing ? { status: "queued" as const, steps: [], createdAt: null, finishedAt: null, attempts: 0, lastError: null } : null);
  const showJob = shown && (editing || shown.status === "failed" || s.status === "failed");
  const progress = showJob && shown && (
    <JobProgress
      title={shown.status === "failed" ? "The edit stopped" : s.masterUrl ? "Rendering the new edit" : "Editing the sermon"}
      defs={EDIT_STEPS}
      steps={shown.steps}
      status={shown.status}
      since={shown.createdAt}
      until={shown.finishedAt}
      attempts={shown.attempts}
      lastError={shown.lastError}
      variant={s.masterUrl ? "compact" : "hero"}
      testId="edit-progress"
      footer={
        shown.status === "failed" ? (
          <button type="button" className="btn-create" onClick={() => onEdit(undefined)} disabled={rendering}>
            Try the edit again
          </button>
        ) : (
          <p className="text-xs text-muted">
            {s.masterUrl
              ? "The previous edit stays below until the new one is ready."
              : "A full service takes a few minutes. You can leave this page; the edit keeps going."}
          </p>
        )
      }
    />
  );

  if (!s.masterUrl) {
    return (
      <div className="space-y-4">
        {progress}
        {!shown && (
          <section className="grain grain-soft relative overflow-hidden rounded-3xl bg-surface p-8 ring-1 ring-line ring-inset sm:p-12">
            <div className="aurora motion-safe:animate-drift" />
            <p className="text-xs font-medium tracking-[0.14em] text-ink/70 uppercase">Ready to edit</p>
            <h2 className="mt-2 max-w-xl text-3xl font-semibold tracking-tight text-balance">Turn the service recording into a finished sermon</h2>
            <p className="mt-3 max-w-xl text-sm text-ink/80 text-pretty">
              Studio removes the worship songs and announcements around the sermon, shortens pauses longer than {EDIT_RULES.minPauseSeconds} seconds, evens out the volume
              and adds your opening and closing clips. Nothing is published.
            </p>
            <button type="button" className="btn-create mt-6 px-5 py-2.5 text-[15px]" onClick={() => onEdit(undefined)} disabled={rendering} data-testid="edit-sermon-hero">
              <Icon name="sparkle" />
              Edit sermon
            </button>
          </section>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <Tabs
        label="Sermon tools"
        value={tab}
        onChange={onTab}
        options={[
          { value: "watch", label: "Watch", icon: "play" },
          ...(s.sermonStartSeconds != null && s.sermonEndSeconds != null ? ([{ value: "review", label: "Review the cut", icon: "columns", testId: "tab-review" }] as const) : []),
          { value: "publish", label: "Publish", icon: "send", testId: "tab-publish" },
          { value: "details", label: "Details", icon: "film", testId: "tab-details" },
        ]}
      />
      {progress}

      {tab === "watch" && (
        <section aria-label="Edited sermon" className="space-y-4">
          {/* key: a new render is a new file; remount so the player loads it. */}
          <MasterPlayer key={s.masterUrl} s={s} src={s.masterUrl} />
          {s.report && <Highlights s={s} />}
        </section>
      )}
      {tab === "review" && s.sermonStartSeconds != null && s.sermonEndSeconds != null && (
        <SermonReview key={`${s.sermonStartSeconds}-${s.sermonEndSeconds}`} s={s} disabled={editing || rendering} onRender={(times) => onEdit(times)} />
      )}
      {tab === "publish" && <Publishing s={s} youtubeNotice={youtubeNotice} />}
      {tab === "details" && (
        <div className="space-y-4">
          {s.report && <EditSummary s={s} />}
          <AiUsageCard s={s} />
          <DeleteSermon s={s} />
        </div>
      )}
    </div>
  );
}

/**
 * The edited master. Its first frame is the fade-in from black, so until it plays it shows the sermon's cover with
 * one big play button, the way a song page does.
 */
function MasterPlayer({ s, src }: { s: SermonDetail; src: string }) {
  const video = useRef<HTMLVideoElement>(null);
  const [started, setStarted] = useState(false);
  return (
    <div className="relative overflow-hidden rounded-2xl bg-black shadow-2xl ring-1 ring-line">
      <video ref={video} src={src} controls={started} preload="metadata" onPlay={() => setStarted(true)} className="aspect-video w-full" data-testid="master-video" />
      {!started && (
        <button
          type="button"
          onClick={() => {
            setStarted(true);
            void video.current?.play().catch(() => {});
          }}
          className="group absolute inset-0 text-left"
          aria-label={`Play ${s.title}`}
        >
          <Cover id={s.id} className="absolute inset-0 opacity-90" />
          <span className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/20 to-transparent" />
          <span className="absolute inset-0 grid place-items-center">
            <span className="grid size-14 place-items-center rounded-full bg-cream sm:size-20 text-canvas shadow-2xl transition-transform duration-150 ease-(--ease-out) group-hover:scale-105 group-active:scale-[0.97]">
              <Icon name="play" className="size-6 translate-x-0.5 sm:size-8" />
            </span>
          </span>
          <span className="absolute inset-x-6 bottom-5 hidden sm:inset-x-8 sm:bottom-7 sm:block">
            <span className="block text-xs font-medium tracking-[0.14em] text-white/75 uppercase">Edited sermon</span>
            <span className="mt-1 block text-2xl font-semibold tracking-tight text-balance text-white sm:text-3xl">{s.title}</span>
            <span className="mt-1 block font-mono text-sm text-white/75">{formatTimestamp(s.durationSeconds)}</span>
          </span>
        </button>
      )}
    </div>
  );
}

/** Four numbers under the player that say what the edit did. */
function Highlights({ s }: { s: SermonDetail }) {
  const r = s.report!;
  const items: [string, string][] = [
    ["Edited length", formatDuration(r.outputDurationSeconds)],
    ["Cut from the service", formatDuration(r.rawDurationSeconds - (r.sermonEndSeconds - r.sermonStartSeconds) - closingSeconds(r))],
    ["Pauses shortened", r.pausesShortened ? `${r.pausesShortened} · ${r.pauseSecondsRemoved.toFixed(0)} s` : "None"],
    ["Volume", r.inputLoudnessLufs != null ? `${r.inputLoudnessLufs.toFixed(0)} → ${r.targetLoudnessLufs} LUFS` : `${r.targetLoudnessLufs} LUFS`],
  ];
  return (
    <dl className="grid grid-cols-2 gap-2 md:grid-cols-4">
      {items.map(([k, v]) => (
        <div key={k} className="rounded-2xl bg-surface px-4 py-3 ring-1 ring-line ring-inset">
          <dt className="text-xs text-faint">{k}</dt>
          <dd className="mt-1 font-mono text-base font-medium tabular-nums">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Seconds of the benediction kept after the sermon, 0 when the edit ends on the sermon. */
const closingSeconds = (r: NonNullable<SermonDetail["report"]>) =>
  r.closingStartSeconds != null && r.closingEndSeconds != null ? r.closingEndSeconds - r.closingStartSeconds : 0;

const METHOD_TEXT: Record<NonNullable<SermonDetail["boundaryMethod"]>, string> = {
  audio: "found by listening for speech and music, without a transcript",
  "audio+transcript": "found from speech, music and the transcript",
  "whole-recording": "no clear sermon found, so the whole recording is used",
  manual: "set by you",
};

function EditSummary({ s }: { s: SermonDetail }) {
  const r = s.report!;
  const rows: [string, string][] = [
    ["Sermon in the recording", `${formatTimestamp(r.sermonStartSeconds)} to ${formatTimestamp(r.sermonEndSeconds)} (${METHOD_TEXT[r.boundaryMethod]})`],
    ["Pauses shortened", r.pausesShortened ? `${r.pausesShortened}, ${r.pauseSecondsRemoved.toFixed(1)} s removed` : "None longer than 1.5 s"],
    ...(r.closingStartSeconds != null && r.closingEndSeconds != null
      ? ([["Benediction", `${formatTimestamp(r.closingStartSeconds)} to ${formatTimestamp(r.closingEndSeconds)}, kept as the ending (what came between it and the sermon is left out)`]] as [string, string][])
      : []),
    ["Volume", r.inputLoudnessLufs != null ? `${r.inputLoudnessLufs.toFixed(1)} LUFS evened to ${r.targetLoudnessLufs} LUFS` : `Evened to ${r.targetLoudnessLufs} LUFS`],
    ["Opening clip", r.openingClipSeconds != null ? `${r.openingClipSeconds.toFixed(1)} s, plays first` : "None"],
    ["Closing clip", r.closingClipSeconds != null ? `${r.closingClipSeconds.toFixed(1)} s, plays last` : "None"],
    ["Edited length", `${formatDuration(r.outputDurationSeconds)} (recording was ${formatDuration(r.rawDurationSeconds)})`],
  ];
  return (
    <dl className="panel grid gap-x-6 gap-y-2.5 p-5 text-sm sm:grid-cols-[auto_1fr]" data-testid="edit-summary">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-muted">{k}</dt>
          <dd className="text-ink tabular-nums">{v}</dd>
        </div>
      ))}
    </dl>
  );
}


/** Delete the sermon and everything made from it, after one confirm. Videos already on YouTube stay there. */
function DeleteSermon({ s }: { s: SermonDetail }) {
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const remove = useMutation({
    mutationFn: () => deleteSermon(s.id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: overviewQuery.queryKey });
      await navigate({ to: "/", search: { deleted: s.title } });
      queryClient.removeQueries({ queryKey: sermonQuery(s.id).queryKey });
    },
  });
  const clips = s.publishing.clips.clips;
  const onYouTube = (s.publishing.youtube.video ? 1 : 0) + clips.filter((c) => c.youtube).length;
  const goes = [
    "the recording you uploaded",
    s.masterUrl && "the edited sermon",
    s.publishing.clips.job && "its transcript",
    clips.length > 0 && plural(clips.length, "clip"),
    s.publishing.podcast.episode && "its podcast episode",
  ].filter((x): x is string => Boolean(x));
  const list = goes.length > 1 ? `${goes.slice(0, -1).join(", ")} and ${goes.at(-1)}` : goes[0];

  return (
    <section aria-labelledby="delete-sermon" className="panel flex flex-wrap items-center justify-between gap-4 p-5" data-testid="delete-sermon">
      <div className="min-w-0 flex-1 basis-72">
        <h3 id="delete-sermon" className="font-semibold tracking-tight">
          Delete sermon
        </h3>
        <p className="mt-0.5 text-sm text-muted text-pretty">Removes this sermon from Studio with its recording, transcript and clips.</p>
      </div>
      <button type="button" className="btn-secondary" onClick={() => setOpen(true)} data-testid="delete-sermon-open">
        <Icon name="trash" className="size-3.5" />
        Delete sermon
      </button>
      {open && (
        <ConfirmDelete
          title={`Delete ${quotedEnd(s.title, "?")}`}
          confirmLabel="Delete sermon"
          pendingLabel="Deleting…"
          pending={remove.isPending}
          error={remove.error}
          onConfirm={() => remove.mutate()}
          onClose={() => {
            setOpen(false);
            remove.reset();
          }}
          testId="delete-sermon-dialog"
        >
          <p>
            Studio deletes {list}. You can't undo this.
          </p>
          {onYouTube > 0 ? (
            <p className="note-warn" data-testid="delete-sermon-youtube">
              {onYouTube === 1 ? "1 video is" : `${onYouTube} videos are`} already on YouTube. {onYouTube === 1 ? "It stays" : "They stay"} there. To remove{" "}
              {onYouTube === 1 ? "it" : "them"}, delete {onYouTube === 1 ? "it" : "them"} in YouTube Studio.
            </p>
          ) : (
            <p>Nothing has been posted to YouTube from this sermon.</p>
          )}
        </ConfirmDelete>
      )}
    </section>
  );
}
