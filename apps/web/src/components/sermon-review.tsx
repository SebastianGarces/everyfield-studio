import type { SermonDetail, StartChoice, StartPick, TimelineRegion } from "@studio/shared";
import { useRef, useState } from "react";
import { editSermonEnd } from "../lib/edit-times";
import { formatTimestamp, parseTimestamp } from "../lib/format";
import { Icon } from "./ui";

const round1 = (n: number) => Math.round(n * 10) / 10;
const MIN_SERMON = 5;

type Side = "original" | "edit";


/**
 * Review the cut: the original recording beside the edited sermon, and a timeline of the original where the
 * sermon's start and end are dragged. "Compare start" and "Compare end" cue both players at the same moment so the
 * cut can be heard on each side; one side plays sound at a time.
 */
export function SermonReview({
  s,
  disabled,
  onRender,
}: {
  s: SermonDetail;
  disabled: boolean;
  onRender: (t: { startSeconds: number; endSeconds: number }) => void;
}) {
  const [start, setStart] = useState(s.sermonStartSeconds!);
  const [end, setEnd] = useState(s.sermonEndSeconds!);
  const raw = useRef<HTMLVideoElement>(null);
  const edit = useRef<HTMLVideoElement>(null);
  const [rawTime, setRawTime] = useState(start);
  const [rawUnplayable, setRawUnplayable] = useState(false);
  const [hear, setHear] = useState<Side>("original");
  const max = s.rawDurationSeconds ?? end;
  const changed = Math.abs(start - s.sermonStartSeconds!) > 0.05 || Math.abs(end - s.sermonEndSeconds!) > 0.05;
  const tooShort = end - start < MIN_SERMON;
  const editStart = s.report?.openingClipSeconds ?? 0;
  const editEnd = editSermonEnd(s);

  const cue = (v: HTMLVideoElement | null, at: number, play: boolean, muted: boolean) => {
    if (!v) return;
    v.currentTime = Math.max(0, at);
    v.muted = muted;
    if (play) void v.play().catch(() => {});
  };
  const listen = (at: number) => cue(raw.current, Math.min(max, at), true, false);
  const compare = (which: "start" | "end") => {
    const back = which === "start" ? 3 : 6;
    cue(raw.current, (which === "start" ? start : end) - back, true, hear !== "original");
    cue(edit.current, (which === "start" ? editStart : editEnd) - back, true, hear !== "edit");
  };
  const pick = (side: Side) => {
    setHear(side);
    if (raw.current) raw.current.muted = side !== "original";
    if (edit.current) edit.current.muted = side !== "edit";
  };

  return (
    <section aria-labelledby="review-heading" className="space-y-5" data-testid="sermon-review">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="review-heading" className="text-lg font-semibold tracking-tight">
            Original and edit, side by side
          </h2>
          <p className="mt-0.5 max-w-2xl text-sm text-muted text-pretty">
            Drag the sermon's start and end on the original recording, compare the cut on both sides, then render again. Long pauses at either end are
            still shortened.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div role="radiogroup" aria-label="Sound from" className="inline-flex rounded-full bg-white/[0.05] p-1 text-xs ring-1 ring-line ring-inset">
            {(["original", "edit"] as const).map((side) => (
              <button
                key={side}
                type="button"
                role="radio"
                aria-checked={hear === side}
                onClick={() => pick(side)}
                className={`rounded-full px-3 py-1 font-medium transition-colors duration-150 ${hear === side ? "bg-cream text-canvas" : "text-muted hover:text-ink"}`}
              >
                Hear {side === "original" ? "original" : "edit"}
              </button>
            ))}
          </div>
          <button type="button" className="btn-secondary" onClick={() => compare("start")} data-testid="compare-start">
            Compare start
          </button>
          <button type="button" className="btn-secondary" onClick={() => compare("end")} data-testid="compare-end">
            Compare end
          </button>
        </div>
      </div>

      {s.startPick?.confidence === "low" ? (
        <p className="note-warn" data-testid="check-start">
          Check the start: Studio isn't sure where the message begins. Listen to the first few seconds, or pick one of the places below.
        </p>
      ) : s.boundaryMethod === "audio" ? (
        <p className="note-warn" data-testid="check-start">
          Check the start: no transcript was used, so announcements spoken right before the sermon may still be in. Listen to the first few seconds.
        </p>
      ) : (
        // Edited before Studio looked for where the message begins (#38): no start pick was ever made.
        s.status === "ready" &&
        !s.startPick && (
          <p className="note-muted" data-testid="start-pick-new">
            Studio can now find where the message begins. Edit again from scratch to check the start.
          </p>
        )
      )}

      {s.startPick && (
        <StartChoices
          pick={s.startPick}
          start={start}
          disabled={disabled}
          onPick={(t) => {
            setStart(t);
            listen(t);
          }}
          onListen={(t) => listen(t)}
        />
      )}

      <div className="grid gap-4 md:grid-cols-2">
        <Player label="Original recording" detail={`${formatTimestamp(max)} · the whole service`} active={hear === "original"}>
          {s.rawUrl && !rawUnplayable ? (
            <video
              ref={raw}
              src={`${s.rawUrl}#t=${Math.max(0, s.sermonStartSeconds! - 3)}`}
              controls
              preload="metadata"
              muted={hear !== "original"}
              onTimeUpdate={(e) => setRawTime(e.currentTarget.currentTime)}
              onSeeked={(e) => setRawTime(e.currentTarget.currentTime)}
              onError={() => setRawUnplayable(true)}
              className="aspect-video w-full bg-black"
              data-testid="raw-video"
            />
          ) : (
            <div className="grid aspect-video place-items-center bg-black/60 p-6 text-center text-sm text-muted" data-testid="raw-unplayable">
              {s.rawUrl ? "This browser can't play the original recording's format. Check the start and end in the edited video." : "The original recording isn't available."}
            </div>
          )}
        </Player>
        <Player label="Edited sermon" detail={`${formatTimestamp(s.durationSeconds)} · what gets published`} active={hear === "edit"}>
          {s.masterUrl && (
            <video key={s.masterUrl} ref={edit} src={`${s.masterUrl}#t=${editStart + 1}`} controls preload="metadata" muted={hear !== "edit"} className="aspect-video w-full bg-black" data-testid="review-edit-video" />
          )}
        </Player>
      </div>

      <div className="panel space-y-4 p-4 sm:p-5">
        {s.timeline.length > 0 && (
          <BoundaryTimeline
            regions={s.timeline}
            total={max}
            start={start}
            end={end}
            playhead={rawTime}
            disabled={disabled}
            onChange={(a, b) => {
              setStart(a);
              setEnd(b);
            }}
            onSeek={(t) => cue(raw.current, t, false, hear !== "original")}
            onRelease={(edge, a, b) => listen(edge === "start" ? a - 3 : b - 6)}
          />
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <TimeControl
            label="Start"
            value={start}
            detected={s.detectedStartSeconds}
            min={0}
            max={end - MIN_SERMON}
            onChange={setStart}
            onStep={(t) => listen(t)}
            onListen={() => listen(start - 3)}
            listenLabel="Listen from 3 s before"
            disabled={disabled}
          />
          <TimeControl
            label="End"
            value={end}
            detected={s.detectedEndSeconds}
            min={start + MIN_SERMON}
            max={max}
            onChange={setEnd}
            onStep={(t) => listen(t - 6)}
            onListen={() => listen(end - 6)}
            listenLabel="Listen to the last 6 s"
            disabled={disabled}
          />
        </div>

        <div className="flex flex-wrap items-center gap-3 border-t border-line pt-4">
          <button
            type="button"
            className="btn-create"
            disabled={disabled || !changed || tooShort}
            onClick={() => onRender({ startSeconds: round1(start), endSeconds: round1(end) })}
            data-testid="rerender"
          >
            <Icon name="sparkle" />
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
          {tooShort && <p className="text-sm text-danger">The sermon must be at least 5 seconds long.</p>}
          {!changed && <p className="text-xs text-faint">Move either end to render again.</p>}
        </div>
      </div>
    </section>
  );
}

function Player({ label, detail, active, children }: { label: string; detail: string; active: boolean; children: React.ReactNode }) {
  return (
    <figure className={`overflow-hidden rounded-2xl bg-surface ring-1 ring-inset transition-shadow duration-150 ${active ? "ring-brand/60" : "ring-line"}`}>
      {children}
      <figcaption className="flex items-center justify-between gap-2 px-4 py-2.5 text-sm">
        <span className="flex items-center gap-2 font-medium">
          {active && <Icon name="waveform" className="size-3.5 text-brand" />}
          {label}
        </span>
        <span className="font-mono text-xs text-faint">{detail}</span>
      </figcaption>
    </figure>
  );
}

const REGION_CLASS: Record<TimelineRegion["kind"], string> = {
  speech: "bg-[oklch(0.75_0.1_230)]",
  music: "bg-[oklch(0.7_0.15_300)]",
  silence: "bg-transparent",
};

type Edge = "start" | "end";

/**
 * The original recording as a bar: speech and music stretches, the sermon inside a pink frame whose two edges
 * drag. Shift slows a drag tenfold for fine placement; arrow keys move a focused edge by 1 s (Shift: 10 s).
 * Clicking the bar outside the frame cues the original there.
 */
function BoundaryTimeline({
  regions,
  total,
  start,
  end,
  playhead,
  disabled,
  onChange,
  onSeek,
  onRelease,
}: {
  regions: TimelineRegion[];
  total: number;
  start: number;
  end: number;
  playhead: number;
  disabled: boolean;
  onChange: (start: number, end: number) => void;
  onSeek: (t: number) => void;
  onRelease: (edge: Edge, start: number, end: number) => void;
}) {
  const bar = useRef<HTMLDivElement>(null);
  const drag = useRef<{ edge: Edge; pointerId: number; x: number; from: number; last: [number, number] } | null>(null);
  const [active, setActive] = useState<Edge | null>(null);
  const pct = (t: number) => `${(Math.min(Math.max(t, 0), total) / total) * 100}%`;
  const clampEdge = (edge: Edge, t: number): [number, number] =>
    edge === "start" ? [round1(Math.min(Math.max(t, 0), end - MIN_SERMON)), end] : [start, round1(Math.max(Math.min(t, total), start + MIN_SERMON))];

  const begin = (edge: Edge) => (e: React.PointerEvent) => {
    if (disabled || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { edge, pointerId: e.pointerId, x: e.clientX, from: edge === "start" ? start : end, last: [start, end] };
    setActive(edge);
  };
  const move = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || d.pointerId !== e.pointerId || !bar.current) return;
    const perPx = total / bar.current.clientWidth;
    const next = clampEdge(d.edge, d.from + (e.clientX - d.x) * perPx * (e.shiftKey ? 0.1 : 1));
    d.last = next;
    onChange(...next);
    onSeek(d.edge === "start" ? next[0] : next[1]);
  };
  const up = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || d.pointerId !== e.pointerId) return;
    drag.current = null;
    setActive(null);
    onRelease(d.edge, ...d.last);
  };
  const keys = (edge: Edge) => (e: React.KeyboardEvent) => {
    const dir = e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : e.key === "ArrowRight" || e.key === "ArrowUp" ? 1 : 0;
    if (!dir || disabled) return;
    e.preventDefault();
    const next = clampEdge(edge, (edge === "start" ? start : end) + dir * (e.shiftKey ? 10 : 1));
    onChange(...next);
    onSeek(edge === "start" ? next[0] : next[1]);
  };

  return (
    <figure data-testid="boundary-timeline">
      {/* On a phone the sermon's range gets its own line above the ends: three labels don't fit in one row at 390px. */}
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 font-mono text-xs text-faint">
        <span>0:00</span>
        <span className="text-ink max-sm:order-first max-sm:w-full">
          Sermon {formatTimestamp(start)} → {formatTimestamp(end)} <span className="text-faint">({formatTimestamp(end - start)})</span>
        </span>
        <span>{formatTimestamp(total)}</span>
      </div>
      <div
        ref={bar}
        className="relative h-16 cursor-pointer touch-none rounded-xl bg-black/40 ring-1 ring-line select-none ring-inset"
        onPointerDown={(e) => {
          if (!bar.current || e.button !== 0) return;
          const r = bar.current.getBoundingClientRect();
          onSeek(((e.clientX - r.left) / r.width) * total);
        }}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
      >
        <div aria-hidden className="absolute inset-0 overflow-hidden rounded-xl">
          {regions
            .filter((r) => r.kind !== "silence")
            .map((r) => (
              <div
                key={`${r.kind}-${r.startSeconds}`}
                className={`absolute ${r.kind === "speech" ? "inset-y-4" : "inset-y-6"} rounded-[2px] ${REGION_CLASS[r.kind]} opacity-60`}
                style={{ left: pct(r.startSeconds), width: `calc(${pct(r.endSeconds)} - ${pct(r.startSeconds)})` }}
              />
            ))}
          {/* Everything outside the sermon is dimmed: it is cut. */}
          <div className="absolute inset-y-0 left-0 bg-black/55" style={{ width: pct(start) }} />
          <div className="absolute inset-y-0 right-0 bg-black/55" style={{ left: pct(end) }} />
        </div>
        <div aria-hidden className="pointer-events-none absolute inset-y-0 border-y-2 border-brand" style={{ left: pct(start), width: `calc(${pct(end)} - ${pct(start)})` }} />
        <EdgeHandle edge="start" at={pct(start)} value={start} active={active === "start"} disabled={disabled} onPointerDown={begin("start")} onKeyDown={keys("start")} />
        <EdgeHandle edge="end" at={pct(end)} value={end} active={active === "end"} disabled={disabled} onPointerDown={begin("end")} onKeyDown={keys("end")} />
        <div aria-hidden className="pointer-events-none absolute -inset-y-1 w-0.5 -translate-x-1/2 rounded-full bg-cream" style={{ left: pct(playhead) }} />
      </div>
      <figcaption className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-faint">
        <span className="flex items-center gap-1.5">
          <span aria-hidden className={`size-2.5 rounded-sm ${REGION_CLASS.speech}`} /> Speech
        </span>
        <span className="flex items-center gap-1.5">
          <span aria-hidden className={`size-2.5 rounded-sm ${REGION_CLASS.music}`} /> Music
        </span>
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="size-2.5 rounded-sm border-2 border-brand" /> Sermon
        </span>
        <span className="ml-auto">
          Drag an edge · hold <span className="kbd">Shift</span> for fine moves · click the bar to cue the original
        </span>
      </figcaption>
    </figure>
  );
}

function EdgeHandle({
  edge,
  at,
  value,
  active,
  disabled,
  onPointerDown,
  onKeyDown,
}: {
  edge: Edge;
  at: string;
  value: number;
  active: boolean;
  disabled: boolean;
  onPointerDown: (e: React.PointerEvent) => void;
  onKeyDown: (e: React.KeyboardEvent) => void;
}) {
  return (
    <div
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={edge === "start" ? "Sermon start" : "Sermon end"}
      aria-valuenow={Math.round(value * 10) / 10}
      aria-valuetext={formatTimestamp(value)}
      aria-disabled={disabled}
      className={`absolute -inset-y-1 z-10 flex w-4 items-center justify-center bg-brand outline-offset-2 focus-visible:outline-2 focus-visible:outline-cream ${
        edge === "start" ? "-translate-x-full rounded-l-lg" : "rounded-r-lg"
      } ${disabled ? "cursor-not-allowed opacity-60" : "cursor-ew-resize"}`}
      style={{ left: at }}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      data-testid={`boundary-handle-${edge}`}
    >
      <span aria-hidden className="h-6 w-0.5 rounded bg-white/80" />
      {active && (
        <span className="absolute -top-8 rounded-full bg-cream px-2 py-0.5 font-mono text-[11px] whitespace-nowrap text-canvas shadow-lg">{formatTimestamp(value)}</span>
      )}
    </div>
  );
}

function TimeControl(props: {
  label: string;
  value: number;
  detected: number | null;
  min: number;
  max: number;
  onChange: (v: number) => void;
  /** After a step button moved the time: replay from there. */
  onStep: (v: number) => void;
  onListen: () => void;
  listenLabel: string;
  disabled: boolean;
}) {
  const { label, value, detected, min, max, onChange, disabled } = props;
  const [text, setText] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const id = `time-${label.toLowerCase()}`;
  const set = (v: number) => {
    const next = round1(Math.min(Math.max(v, Math.max(0, min)), max));
    onChange(next);
    setText(null);
    setInvalid(false);
    return next;
  };
  const step = (d: number) => props.onStep(set(value + d));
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
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        {[-10, -1].map((d) => (
          <button key={d} type="button" className="btn-secondary px-2.5 font-mono text-xs" disabled={disabled} onClick={() => step(d)} aria-label={`${label} ${-d} seconds earlier`}>
            {d}s
          </button>
        ))}
        <input
          id={id}
          className="w-28 rounded-full bg-white/[0.05] px-3 py-1.5 text-center font-mono text-sm tabular-nums ring-1 ring-line ring-inset focus-visible:outline-2 focus-visible:outline-brand aria-invalid:ring-danger"
          value={text ?? formatTimestamp(value)}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), commit())}
          disabled={disabled}
          inputMode="decimal"
          aria-invalid={invalid}
          aria-describedby={`${id}-hint`}
        />
        {[1, 10].map((d) => (
          <button key={d} type="button" className="btn-secondary px-2.5 font-mono text-xs" disabled={disabled} onClick={() => step(d)} aria-label={`${label} ${d} seconds later`}>
            +{d}s
          </button>
        ))}
        <button type="button" className="btn-ghost px-2.5 text-xs" onClick={props.onListen}>
          <Icon name="play" className="size-3" />
          {props.listenLabel}
        </button>
      </div>
      <p id={`${id}-hint`} className={`mt-1.5 text-xs ${invalid ? "text-danger" : "text-faint"}`}>
        {invalid
          ? "Use minutes and seconds, like 12:05 or 1:02:30."
          : detected == null || Math.abs(moved) < 0.05
            ? `Detected at ${formatTimestamp(detected)}`
            : `Detected at ${formatTimestamp(detected)}, moved ${moved > 0 ? "+" : "−"}${Math.abs(moved).toFixed(1)} s`}
      </p>
    </div>
  );
}

/** The current start counts as a choice when it sits within this of it. */
const ON_CHOICE = 0.25;

/**
 * Where the edit starts, with the transcript line it opens on, and the other likely starts (the welcome, an
 * interview, the scripture reading), each one click away. Choosing one cues the original there and plays it, so the
 * pastor hears the new opening at once; "Render with these times" makes it the edit.
 */
function StartChoices({
  pick,
  start,
  disabled,
  onPick,
  onListen,
}: {
  pick: StartPick;
  start: number;
  disabled: boolean;
  onPick: (t: number) => void;
  onListen: (t: number) => void;
}) {
  // Studio's pick first, then the others in the order they happen in the service.
  const choices: (StartChoice & { found: boolean })[] = [
    { ...pick.chosen, found: true },
    ...[...pick.alternates].sort((a, b) => a.startSeconds - b.startSeconds).map((c) => ({ ...c, found: false })),
  ];
  const current = choices.find((c) => Math.abs(c.startSeconds - start) < ON_CHOICE);
  return (
    <div className="panel space-y-3 p-4 sm:p-5" data-testid="start-choices">
      <div>
        <h3 className="text-sm font-semibold">Where the edit starts</h3>
        <p className="mt-0.5 text-sm text-muted text-pretty" data-testid="start-summary">
          {current ? (
            <>
              At <span className="font-mono tabular-nums text-ink">{formatTimestamp(start)}</span>
              {current.line ? <>, on “{current.line}”</> : null}
            </>
          ) : (
            <>
              At <span className="font-mono tabular-nums text-ink">{formatTimestamp(start)}</span>, moved by hand
            </>
          )}
          {pick.reason && current?.found ? <span className="text-faint"> · {pick.reason}</span> : null}
        </p>
      </div>
      <ul className="divide-y divide-line rounded-xl ring-1 ring-line ring-inset">
        {choices.map((c) => {
          const here = c === current;
          return (
            <li key={`${c.startSeconds}`} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5" data-testid="start-choice">
              <span className="w-16 shrink-0 font-mono text-sm tabular-nums">{formatTimestamp(c.startSeconds)}</span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium">
                  {c.label}
                  {c.found && <span className="ml-2 text-xs font-normal text-faint">Studio's pick</span>}
                </span>
                {c.line && <span className="block truncate text-xs text-muted">“{c.line}”</span>}
              </span>
              <button type="button" className="btn-ghost px-2.5 text-xs" onClick={() => onListen(c.startSeconds)} aria-label={`Play the original from ${formatTimestamp(c.startSeconds)}`}>
                <Icon name="play" className="size-3" />
                Play
              </button>
              {here ? (
                <span className="w-36 text-center text-xs text-faint" data-testid="start-current">
                  Current start
                </span>
              ) : (
                <button type="button" className="btn-secondary w-36 text-xs" disabled={disabled} onClick={() => onPick(c.startSeconds)} data-testid="start-here">
                  Start here instead
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
