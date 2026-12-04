import { EDIT_RULES, EDIT_STEPS, type JobStep, type SermonDetail, type StepStatus, type TimelineRegion } from "@studio/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { SermonStatusBadge } from "../components/status";
import { sermonQuery, startEdit } from "../lib/api";
import { formatDuration, formatPreachedOn, formatTimestamp, missingClipsNote, parseTimestamp } from "../lib/format";

export const Route = createFileRoute("/sermons/$sermonId")({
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
  const { data: s } = useQuery({ ...sermonQuery(sermonId), initialData: Route.useLoaderData() });
  const queryClient = useQueryClient();
  const edit = useMutation({
    mutationFn: (times?: { startSeconds: number; endSeconds: number }) => startEdit(s.id, { baseRevision: s.editRevision, ...times }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: sermonQuery(s.id).queryKey }),
  });
  const job = s.editJob;
  const editing = s.status === "processing";
  const note = missingClipsNote(s.opening != null, s.closing != null);

  return (
    <div className="mx-auto max-w-4xl px-4 py-6 sm:px-8 sm:py-8">
      <Link to="/" className="text-sm text-muted hover:text-ink">
        ← Sermons
      </Link>
      <header className="mt-2 flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-semibold tracking-tight">{s.title}</h1>
            <SermonStatusBadge status={s.status} />
          </div>
          <p className="mt-0.5 text-sm text-muted tabular-nums">
            {formatPreachedOn(s.preachedOn)} · recording {formatDuration(s.rawDurationSeconds)}
            {s.durationSeconds != null && <> · edited {formatDuration(s.durationSeconds)}</>}
          </p>
          {note && <p className="mt-1 text-sm text-muted">{note}</p>}
        </div>
        {!editing && (
          <button
            type="button"
            className={s.masterUrl ? "btn-secondary" : "btn-primary"}
            disabled={edit.isPending}
            onClick={() => edit.mutate(undefined)}
            data-testid="edit-sermon"
          >
            {s.masterUrl ? "Edit again from scratch" : "Edit sermon"}
          </button>
        )}
      </header>

      {edit.error && (
        <p role="alert" className="mt-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
          {edit.error.message}
        </p>
      )}

      {!job && !s.masterUrl && (
        <section className="mt-6 rounded-xl border border-line bg-white p-5 text-sm">
          <p className="font-medium">Ready to edit</p>
          <p className="mt-1 text-muted">
            Edit sermon removes the worship songs and announcements around the sermon, shortens pauses longer than{" "}
            {EDIT_RULES.minPauseSeconds} seconds, evens out the volume and adds your opening and closing clips. Nothing is published.
          </p>
        </section>
      )}

      {job && (editing || job.status === "failed" || s.status === "failed") && <EditProgress steps={job.steps} job={job} />}

      {s.masterUrl && (
        <section aria-label="Edited sermon" className="mt-6 space-y-6">
          <div className="overflow-hidden rounded-xl border border-line bg-black">
            {/* key: a new render is a new file; remount so the player loads it. */}
            <video key={s.masterUrl} src={s.masterUrl} controls preload="metadata" className="aspect-video w-full" data-testid="master-video" />
          </div>
          {editing && <p className="text-sm text-muted">Showing the previous edit while the new one renders.</p>}
          {s.report && <EditSummary s={s} />}
          {s.sermonStartSeconds != null && s.sermonEndSeconds != null && (
            <Nudge
              key={`${s.sermonStartSeconds}-${s.sermonEndSeconds}`}
              s={s}
              disabled={editing || edit.isPending}
              onRender={(times) => edit.mutate(times)}
            />
          )}
          <PublishPlaceholder />
        </section>
      )}
    </div>
  );
}

const STEP_ICON: Record<StepStatus, string> = { pending: "○", running: "◐", done: "✓", skipped: "–", failed: "✕" };
const STEP_CLASS: Record<StepStatus, string> = {
  pending: "text-muted",
  running: "text-brand",
  done: "text-emerald-700",
  skipped: "text-muted",
  failed: "text-red-700",
};

function EditProgress({ steps, job }: { steps: JobStep[]; job: NonNullable<SermonDetail["editJob"]> }) {
  const failed = job.status === "failed";
  const retrying = job.status === "queued" && job.attempts > 0;
  return (
    <section aria-label="Edit progress" className="mt-6 rounded-xl border border-line bg-white p-5" data-testid="edit-progress">
      <h2 className="font-medium">{failed ? "The edit stopped" : job.status === "queued" && !retrying ? "Waiting to start…" : "Editing the sermon…"}</h2>
      <ol className="mt-3 space-y-2 text-sm" aria-live="polite">
        {EDIT_STEPS.map((def) => {
          const st = steps.find((x) => x.key === def.key) ?? { status: "pending" as const, detail: null };
          return (
            <li key={def.key} className="flex gap-3" data-step={def.key} data-status={st.status}>
              <span aria-hidden className={`w-4 text-center ${STEP_CLASS[st.status]} ${st.status === "running" ? "motion-safe:animate-pulse" : ""}`}>
                {STEP_ICON[st.status]}
              </span>
              <span className={st.status === "pending" ? "text-muted" : ""}>
                {def.label}
                <span className="sr-only"> ({st.status})</span>
                {st.detail && <span className="text-muted tabular-nums"> · {st.detail}</span>}
              </span>
            </li>
          );
        })}
      </ol>
      {retrying && <p className="mt-3 text-sm text-muted">The last try failed ({job.lastError}). Trying again shortly.</p>}
      {failed && (
        <p role="alert" className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
          {job.lastError ?? "Unknown error"}. Click Edit sermon to try again.
        </p>
      )}
    </section>
  );
}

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
    ["Volume", r.inputLoudnessLufs != null ? `${r.inputLoudnessLufs.toFixed(1)} LUFS evened to ${r.targetLoudnessLufs} LUFS` : `Evened to ${r.targetLoudnessLufs} LUFS`],
    ["Opening clip", r.openingClipSeconds != null ? `${r.openingClipSeconds.toFixed(1)} s, plays first` : "None"],
    ["Closing clip", r.closingClipSeconds != null ? `${r.closingClipSeconds.toFixed(1)} s, plays last` : "None"],
    ["Edited length", `${formatDuration(r.outputDurationSeconds)} (recording was ${formatDuration(r.rawDurationSeconds)})`],
  ];
  return (
    <dl className="grid gap-x-6 gap-y-2 rounded-xl border border-line bg-white p-5 text-sm sm:grid-cols-[auto_1fr]" data-testid="edit-summary">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-muted">{k}</dt>
          <dd className="tabular-nums">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function Nudge({ s, disabled, onRender }: { s: SermonDetail; disabled: boolean; onRender: (t: { startSeconds: number; endSeconds: number }) => void }) {
  const [start, setStart] = useState(s.sermonStartSeconds!);
  const [end, setEnd] = useState(s.sermonEndSeconds!);
  const raw = useRef<HTMLVideoElement>(null);
  const rawPanel = useRef<HTMLDetailsElement>(null);
  const [rawUnplayable, setRawUnplayable] = useState(false);
  const max = s.rawDurationSeconds ?? end;
  const changed = Math.abs(start - s.sermonStartSeconds!) > 0.05 || Math.abs(end - s.sermonEndSeconds!) > 0.05;
  const tooShort = end - start < 5;

  const listen = (at: number) => {
    const v = raw.current;
    if (!v) return;
    if (rawPanel.current) rawPanel.current.open = true;
    v.currentTime = Math.max(0, Math.min(max, at));
    void v.play();
  };

  return (
    <section aria-labelledby="nudge-heading" className="rounded-xl border border-line bg-white p-5">
      <h2 id="nudge-heading" className="font-medium">
        Where the sermon starts and ends
      </h2>
      <p className="mt-0.5 text-sm text-muted">
        Times are in the original recording. Move either end, listen to check it, then render again. Long pauses at
        either end are still shortened.
      </p>
      {s.boundaryMethod === "audio" && (
        <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900" data-testid="check-start">
          Check the start: no transcript was used, so announcements spoken right before the sermon may still be in.
          Listen to the first few seconds.
        </p>
      )}

      {s.timeline.length > 0 && <Timeline regions={s.timeline} total={max} start={start} end={end} />}

      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <TimeControl
          label="Start"
          value={start}
          detected={s.detectedStartSeconds}
          min={0}
          max={end - 5}
          onChange={setStart}
          onListen={() => listen(start - 3)}
          listenLabel="Listen from 3 s before"
          disabled={disabled}
        />
        <TimeControl
          label="End"
          value={end}
          detected={s.detectedEndSeconds}
          min={start + 5}
          max={max}
          onChange={setEnd}
          onListen={() => listen(end - 6)}
          listenLabel="Listen to the last 6 s"
          disabled={disabled}
        />
      </div>

      {s.rawUrl && (
        <details ref={rawPanel} className="mt-4">
          <summary className="cursor-pointer text-sm text-muted hover:text-ink">Original recording</summary>
          {rawUnplayable ? (
            <p className="mt-2 rounded-lg bg-canvas px-3 py-2 text-sm text-muted" data-testid="raw-unplayable">
              This browser can't play the original recording's format. Check the start and end in the edited video above.
            </p>
          ) : (
            <video
              ref={raw}
              src={s.rawUrl}
              controls
              preload="metadata"
              onError={() => setRawUnplayable(true)}
              className="mt-2 aspect-video w-full rounded-lg bg-black"
            />
          )}
        </details>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button
          type="button"
          className="btn-primary"
          disabled={disabled || !changed || tooShort}
          onClick={() => onRender({ startSeconds: round1(start), endSeconds: round1(end) })}
          data-testid="rerender"
        >
          Render with these times
        </button>
        {changed && (
          <button
            type="button"
            className="btn-secondary"
            disabled={disabled}
            onClick={() => {
              setStart(s.sermonStartSeconds!);
              setEnd(s.sermonEndSeconds!);
            }}
          >
            Undo changes
          </button>
        )}
        {tooShort && <p className="text-sm text-red-700">The sermon must be at least 5 seconds long.</p>}
      </div>
    </section>
  );
}

const round1 = (n: number) => Math.round(n * 10) / 10;

function TimeControl(props: {
  label: string;
  value: number;
  detected: number | null;
  min: number;
  max: number;
  onChange: (v: number) => void;
  onListen: () => void;
  listenLabel: string;
  disabled: boolean;
}) {
  const { label, value, detected, min, max, onChange, disabled } = props;
  const [text, setText] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const id = `time-${label.toLowerCase()}`;
  const set = (v: number) => {
    onChange(round1(Math.min(Math.max(v, Math.max(0, min)), max)));
    setText(null);
    setInvalid(false);
  };
  const commit = () => {
    if (text == null) return;
    const v = parseTimestamp(text);
    if (v == null) return setInvalid(true);
    set(v);
  };
  const moved = detected != null ? value - detected : 0;

  return (
    <div data-testid={`nudge-${label.toLowerCase()}`}>
      <label htmlFor={id} className="field-label">
        {label}
      </label>
      <div className="mt-1 flex flex-wrap items-center gap-1.5">
        {[-5, -1].map((d) => (
          <button key={d} type="button" className="btn-secondary px-2 tabular-nums" disabled={disabled} onClick={() => set(value + d)} aria-label={`${label} ${-d} seconds earlier`}>
            {d}s
          </button>
        ))}
        <input
          id={id}
          className="w-24 rounded-lg border border-line px-2 py-1.5 text-center text-sm tabular-nums focus-visible:outline-2 focus-visible:outline-brand aria-invalid:border-red-500"
          value={text ?? formatTimestamp(value)}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), commit())}
          disabled={disabled}
          inputMode="decimal"
          aria-invalid={invalid}
          aria-describedby={`${id}-hint`}
        />
        {[1, 5].map((d) => (
          <button key={d} type="button" className="btn-secondary px-2 tabular-nums" disabled={disabled} onClick={() => set(value + d)} aria-label={`${label} ${d} seconds later`}>
            +{d}s
          </button>
        ))}
      </div>
      <p id={`${id}-hint`} className={`mt-1 text-xs ${invalid ? "text-red-700" : "text-muted"}`}>
        {invalid
          ? "Use minutes and seconds, like 12:05 or 1:02:30."
          : detected == null || Math.abs(moved) < 0.05
            ? `Detected at ${formatTimestamp(detected)}`
            : `Detected at ${formatTimestamp(detected)}, moved ${moved > 0 ? "+" : "−"}${Math.abs(moved).toFixed(1)} s`}
      </p>
      <button type="button" className="mt-1 text-sm font-medium text-brand hover:underline" onClick={props.onListen}>
        {props.listenLabel}
      </button>
    </div>
  );
}

const REGION_CLASS: Record<TimelineRegion["kind"], string> = {
  speech: "bg-sky-400",
  music: "bg-violet-400",
  silence: "bg-transparent",
};

/** The raw recording as a bar: speech and music stretches, with the sermon window outlined. */
function Timeline({ regions, total, start, end }: { regions: TimelineRegion[]; total: number; start: number; end: number }) {
  const pct = (t: number) => `${(Math.min(Math.max(t, 0), total) / total) * 100}%`;
  return (
    <figure className="mt-4">
      <div className="relative h-6 overflow-hidden rounded-md bg-canvas ring-1 ring-line" aria-hidden>
        {regions
          .filter((r) => r.kind !== "silence")
          .map((r) => (
            <div
              key={`${r.kind}-${r.startSeconds}`}
              className={`absolute inset-y-1 ${REGION_CLASS[r.kind]} opacity-70`}
              style={{ left: pct(r.startSeconds), width: `calc(${pct(r.endSeconds)} - ${pct(r.startSeconds)})` }}
            />
          ))}
        <div
          className="absolute inset-y-0 rounded-sm border-2 border-ink"
          style={{ left: pct(start), width: `calc(${pct(end)} - ${pct(start)})` }}
        />
      </div>
      <figcaption className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="size-2.5 rounded-sm bg-sky-400" /> Speech
        </span>
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="size-2.5 rounded-sm bg-violet-400" /> Music
        </span>
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="size-2.5 rounded-sm border-2 border-ink" /> Sermon ({formatTimestamp(start)} to {formatTimestamp(end)})
        </span>
      </figcaption>
    </figure>
  );
}

/** Part 2 wires these. Until then nothing leaves Studio: publishing always waits for an explicit click. */
function PublishPlaceholder() {
  return (
    <section aria-labelledby="publish-heading" className="rounded-xl border border-line bg-white p-5">
      <h2 id="publish-heading" className="font-medium">
        Publish
      </h2>
      <p className="mt-0.5 text-sm text-muted">Nothing goes to YouTube or the podcast feed until you click Publish.</p>
      <div className="mt-3 flex flex-wrap gap-3">
        {["Publish to YouTube", "Publish to podcast", "Make clips"].map((label) => (
          <button key={label} type="button" className="btn-secondary" disabled title="Coming soon">
            {label}
          </button>
        ))}
      </div>
      <p className="mt-2 text-xs text-muted">Coming soon.</p>
    </section>
  );
}
