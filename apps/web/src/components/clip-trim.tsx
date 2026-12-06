import {
  CAPTION_STRIP,
  CLIP_RULES,
  captionLines,
  type ClipSummary,
  type ClipWindow,
  clampWindow,
  cropWidth,
  formatClipLength,
  REEL_ASPECT,
  rulerStep,
  type SermonDetail,
  snapWindow,
  type TimelineView,
  type TrimEdge,
  toSentences,
  trimBounds,
  viewForWindow,
  type Word,
  wordEdges,
  cutNextTo,
  wordsAround,
  zoomAt,
  zoomLimits,
} from "@studio/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { sermonQuery, transcriptQuery, trimClip, waveformQuery } from "../lib/api";
import { formatTimestamp } from "../lib/format";
import { PlaybackClock } from "./playback-clock";
import { Icon } from "./ui";

/**
 * Trim a clip without rendering: the edited master plays the new range in a live 9:16 preview (the kept crop,
 * as CSS), with the captions the render will burn in. A full-width timeline does the trimming: drag either
 * handle or the whole clip, scrub the playhead, zoom with ctrl/pinch or the slider. Edges snap to words while
 * dragging; holding Alt turns snapping off. Only Save renders.
 */

const PREVIEW_HEIGHT = 520;
/** Timeline rows, in CSS pixels. */
const RULER = 24;
const WAVE = 96;
const WORDS = 36;
const TRACK = RULER + WAVE + WORDS;
/** A dragged edge snaps to a word within this many pixels. */
const SNAP_PX = 10;
/** How much of the end a release of the end handle plays, so the cut is heard without waiting for the whole clip. */
const END_PREVIEW_SECONDS = 3;

type Drag = { kind: TrimEdge | "scrub"; pointerId: number; clientX: number; scrollLeft: number; from: ClipWindow };

export function ClipTrimEditor({ clip, sermon, onClose }: { clip: ClipSummary; sermon: SermonDetail; onClose: () => void }) {
  const qc = useQueryClient();
  const duration = sermon.durationSeconds ?? 0;
  const bounds = useMemo(
    () => trimBounds(duration, sermon.report?.openingClipSeconds ?? null, sermon.report?.closingClipSeconds ?? null),
    [duration, sermon.report],
  );
  const saved: ClipWindow = { startSeconds: clip.startSeconds, endSeconds: clip.endSeconds };
  const [win, setWin] = useState<ClipWindow>(saved);
  const transcript = useQuery(transcriptQuery(sermon.id, clip.editRevision));
  const waveform = useQuery(waveformQuery(sermon.id, clip.editRevision));
  const words = transcript.data?.words ?? EMPTY;
  const edges = useMemo(() => wordEdges(words), [words]);

  const video = useRef<HTMLVideoElement>(null);
  const [time, setTime] = useState(clip.startSeconds);
  const [playing, setPlaying] = useState(false);
  const [loop, setLoop] = useState(true);
  /** Where playback stops (or loops back from): the clip's end, or the end preview. */
  const playFrom = useRef<{ from: number; to: number }>({ from: clip.startSeconds, to: clip.endSeconds });
  const winRef = useRef(win);
  winRef.current = win;
  const loopRef = useRef(loop);
  loopRef.current = loop;

  const seek = useSeeker(video);
  const play = useCallback((from: number, to: number) => {
    const v = video.current;
    if (!v) return;
    playFrom.current = { from, to };
    v.currentTime = from;
    setTime(from);
    void v.play().catch(() => setPlaying(false));
  }, []);
  const pause = useCallback(() => video.current?.pause(), []);
  const togglePlay = () => {
    if (playing) return pause();
    const w = winRef.current;
    play(time >= w.startSeconds && time < w.endSeconds - 0.1 ? time : w.startSeconds, w.endSeconds);
  };

  // While playing: move the playhead every frame and stop or loop at the end of the range.
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const tick = () => {
      const v = video.current;
      if (v) {
        const { from, to } = playFrom.current;
        if (v.currentTime >= to) {
          if (loopRef.current) {
            // An end preview loops into the whole clip from its start.
            const w = winRef.current;
            playFrom.current = { from: w.startSeconds, to: w.endSeconds };
            v.currentTime = from === w.startSeconds ? from : w.startSeconds;
          } else {
            v.pause();
            v.currentTime = to;
          }
        }
        setTime(v.currentTime);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing]);

  const captions = useMemo(() => (words.length ? captionLines(words, win.startSeconds, win.endSeconds) : clip.captions), [words, win, clip.captions]);
  const caption = captions.find((l) => time - win.startSeconds >= l.startSeconds && time - win.startSeconds < l.endSeconds)?.text ?? null;

  const changed = Math.abs(win.startSeconds - saved.startSeconds) > 0.001 || Math.abs(win.endSeconds - saved.endSeconds) > 0.001;
  // Caption fixes the pastor typed are replaced by the transcript's words for the new range: say so before it happens.
  const loosesCaptionFixes = useMemo(() => {
    if (!words.length) return false;
    const fresh = captionLines(words, clip.startSeconds, clip.endSeconds);
    return fresh.length !== clip.captions.length || fresh.some((l, i) => l.text !== clip.captions[i]!.text);
  }, [words, clip]);
  const save = useMutation({
    mutationFn: () => trimClip(clip.id, { captionRevision: clip.captionRevision, ...win }),
    onSuccess: onClose,
    onSettled: () => qc.invalidateQueries({ queryKey: sermonQuery(sermon.id).queryKey }),
  });

  const setEdge = (edge: TrimEdge, w: ClipWindow) => {
    const next = clampWindow(w, edge, bounds);
    setWin(next);
    return next;
  };

  const onDragFrame = (edge: TrimEdge, next: ClipWindow) => {
    pause();
    const t = edge === "end" ? next.endSeconds : next.startSeconds;
    setTime(t);
    seek(t);
  };
  const onDragEnd = (edge: TrimEdge, next: ClipWindow) => {
    if (edge === "end") play(Math.max(next.startSeconds, next.endSeconds - END_PREVIEW_SECONDS), next.endSeconds);
    else play(next.startSeconds, next.endSeconds);
  };

  if (!sermon.masterUrl || !duration) return null;
  const length = win.endSeconds - win.startSeconds;
  const atLimit = length < CLIP_RULES.minSeconds + 0.05 || length > CLIP_RULES.maxSeconds - 0.05;

  return (
    <section
      aria-labelledby={`trim-${clip.id}`}
      className="space-y-5"
      data-testid="clip-trim-editor"
      onKeyDown={(e) => {
        const target = e.target as HTMLElement;
        if (e.key === " " && !target.closest("button, input, textarea, [role=slider]")) {
          e.preventDefault();
          togglePlay();
        }
      }}
    >
      <h2 id={`trim-${clip.id}`} className="sr-only">
        Trim “{clip.title}”
      </h2>
      <div className="grid gap-6 lg:grid-cols-[auto_minmax(0,1fr)]">
        <div className="mx-auto w-fit">
          <LivePreview clip={clip} src={sermon.masterUrl} videoRef={video} caption={caption} onPlaying={setPlaying} onTime={setTime} start={clip.startSeconds} height={400} />
        </div>

        <div className="min-w-0 space-y-5">
          <dl className="grid grid-cols-3 gap-2">
            <Stat label="Start" value={formatTimestamp(win.startSeconds)} testId="trim-start" />
            <Stat label="End" value={formatTimestamp(win.endSeconds)} testId="trim-end" />
            <Stat label="Length" value={length < 60 ? `${length.toFixed(1)} s` : formatTimestamp(length)} testId="trim-length" warn={atLimit} />
          </dl>
          <BoundaryWords label="Starts" words={words} at={win.startSeconds} side="start" onPick={(t) => onDragEnd("start", setEdge("start", { ...win, startSeconds: t }))} />
          <BoundaryWords label="Ends" words={words} at={win.endSeconds} side="end" onPick={(t) => onDragEnd("end", setEdge("end", { ...win, endSeconds: t }))} />
          {transcript.isPending && <div aria-label="Loading the transcript" className="shimmer h-12 rounded-xl bg-white/[0.04]" />}
          {transcript.isError && <p className="note-muted">The transcript couldn't load, so edges won't snap to words.</p>}

          <div className="space-y-3 border-t border-line pt-4">
            <p className="text-xs text-faint text-pretty">
              {atLimit ? `Clips are ${formatClipLength(CLIP_RULES.minSeconds)} to ${formatClipLength(CLIP_RULES.maxSeconds)} long, the most YouTube Shorts and Instagram Reels allow. ` : ""}
              {loosesCaptionFixes ? "Saving rebuilds the captions from the transcript, replacing your caption fixes. " : "Saving rebuilds the captions for the new range. "}
              Nothing renders until you save.
            </p>
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn-primary" disabled={!changed || save.isPending} onClick={() => save.mutate()} data-testid="trim-save">
                {save.isPending ? "Saving…" : "Save and re-render"}
              </button>
              <button type="button" className="btn-secondary" disabled={!changed} onClick={() => onDragEnd("move", setEdge("move", saved))}>
                Reset
              </button>
              <button type="button" className="btn-ghost" onClick={onClose}>
                Close
              </button>
            </div>
            {save.error && (
              <p role="alert" className="note-danger">
                {save.error.message}
              </p>
            )}
          </div>
        </div>
      </div>

      <div className="panel space-y-3 p-4">
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            className="grid size-10 place-items-center rounded-full bg-cream text-canvas transition-transform duration-150 active:scale-95"
            onClick={togglePlay}
            aria-label={playing ? "Pause" : "Play"}
            data-testid="trim-play"
          >
            <Icon name={playing ? "pause" : "play"} className={`size-4 ${playing ? "" : "translate-x-px"}`} />
          </button>
          <PlaybackClock seconds={time - win.startSeconds} total={length} />
          <label className="ml-auto flex items-center gap-2 text-sm text-muted">
            <input type="checkbox" checked={loop} onChange={(e) => setLoop(e.target.checked)} className="size-4 accent-brand" />
            Loop
          </label>
        </div>
        <Timeline
          duration={duration}
          bounds={bounds}
          win={win}
          time={time}
          words={words}
          edges={edges}
          peaks={waveform.data ?? null}
          peaksLoading={waveform.isPending}
          onWindow={(edge, w, final) => {
            setWin(w);
            if (final) onDragEnd(edge, w);
            else onDragFrame(edge, w);
          }}
          onScrub={(t, final) => {
            pause();
            setTime(t);
            seek(t);
            if (final && t >= win.startSeconds && t < win.endSeconds) play(t, win.endSeconds);
          }}
        />
      </div>
    </section>
  );
}

const EMPTY: Word[] = [];

function Stat({ label, value, testId, warn = false }: { label: string; value: string; testId: string; warn?: boolean }) {
  return (
    <div className="rounded-xl bg-white/[0.04] px-3 py-2.5 ring-1 ring-line ring-inset">
      <dt className="text-xs text-faint">{label}</dt>
      <dd className={`mt-0.5 font-mono text-base font-medium tabular-nums ${warn ? "text-warn" : ""}`} data-testid={testId}>
        {value}
      </dd>
    </div>
  );
}

/** Seek a video at most once per frame, so dragging a handle shows frames without queueing hundreds of seeks. */
function useSeeker(video: React.RefObject<HTMLVideoElement | null>) {
  const target = useRef<number | null>(null);
  const raf = useRef(0);
  useEffect(() => () => cancelAnimationFrame(raf.current), []);
  return useCallback(
    (t: number) => {
      target.current = t;
      if (raf.current) return;
      raf.current = requestAnimationFrame(() => {
        raf.current = 0;
        const v = video.current;
        if (v && target.current != null) {
          if (typeof v.fastSeek === "function" && !v.seeking) v.fastSeek(target.current);
          else v.currentTime = target.current;
        }
      });
    },
    [video],
  );
}

/**
 * The master in a 9:16 frame: the clip's kept crop as CSS, or the whole frame for `fit`, with the live caption
 * where the render burns it in. Clicking the caption calls `onCaptionClick` (the caption studio focuses its line).
 */
export function LivePreview({
  clip,
  src,
  videoRef,
  caption,
  onPlaying,
  onTime,
  start,
  height = PREVIEW_HEIGHT,
  onCaptionClick,
  hint = true,
}: {
  clip: ClipSummary;
  src: string;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  caption: string | null;
  onPlaying: (p: boolean) => void;
  onTime: (t: number) => void;
  start: number;
  height?: number;
  onCaptionClick?: () => void;
  hint?: boolean;
}) {
  const PREVIEW_HEIGHT = height;
  const PREVIEW_WIDTH = (height * 9) / 16;
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  // Server-rendered (a deep link to ?tab=captions or trim), the video can load its metadata before hydration
  // attaches onLoadedMetadata: read it once on mount.
  useEffect(() => {
    const v = videoRef.current;
    if (v && v.readyState >= 1 && v.videoWidth) setSize({ w: v.videoWidth, h: v.videoHeight });
  }, [videoRef]);
  const style = useMemo((): React.CSSProperties => {
    if (!size) return { opacity: 0 };
    if (clip.framing === "fit") {
      const h = (PREVIEW_WIDTH * size.h) / size.w;
      return { width: PREVIEW_WIDTH, height: h, left: 0, top: (PREVIEW_HEIGHT - h) / 2 };
    }
    // The render crops `cropWidth` source pixels at `cropX` and scales them to fill 1080x1920.
    const cw = cropWidth(size.w, size.h);
    const scale = PREVIEW_WIDTH / cw;
    const x = clip.cropX ?? (size.w - cw) / 2;
    return { width: size.w * scale, height: size.h * scale, left: -x * scale, top: 0 };
  }, [size, clip.framing, clip.cropX, PREVIEW_WIDTH, PREVIEW_HEIGHT]);

  return (
    <div className="shrink-0">
      <div className="relative overflow-hidden rounded-2xl bg-black shadow-2xl ring-1 ring-line" style={{ width: PREVIEW_WIDTH, height: PREVIEW_HEIGHT }} data-testid="trim-preview">
        {!size && <div aria-hidden className="shimmer absolute inset-0 bg-white/[0.04]" />}
        {clip.framing === "fit" && <div aria-hidden className="absolute inset-0 bg-gradient-to-b from-neutral-800 to-neutral-900" />}
        <video
          ref={videoRef}
          src={`${src}#t=${start}`}
          preload="auto"
          playsInline
          className="absolute max-w-none"
          style={style}
          aria-label={`Preview of ${clip.title}`}
          onLoadedMetadata={(e) => setSize({ w: e.currentTarget.videoWidth, h: e.currentTarget.videoHeight })}
          onPlay={() => onPlaying(true)}
          onPause={() => onPlaying(false)}
          onSeeked={(e) => onTime(e.currentTarget.currentTime)}
        />
        {caption && (
          <div
            className={`absolute inset-x-3 flex items-center justify-center text-center leading-tight font-extrabold text-white [text-shadow:0_0_3px_#000,0_2px_6px_#000] ${
              onCaptionClick ? "cursor-text rounded-lg outline-dashed outline-1 outline-transparent hover:outline-white/50" : "pointer-events-none"
            }`}
            style={{
              top: (PREVIEW_HEIGHT * CAPTION_STRIP.top) / REEL_ASPECT.height,
              height: (PREVIEW_HEIGHT * CAPTION_STRIP.height) / REEL_ASPECT.height,
              fontSize: Math.round(PREVIEW_HEIGHT / 24),
            }}
            onClick={onCaptionClick}
            data-testid="trim-caption"
          >
            {caption}
          </div>
        )}
      </div>
      {hint && <p className="mt-2 text-xs text-faint">
        {clip.framing === "fit" ? "Whole frame, over a blurred fill in the render" : clip.framing === "crop" ? "The clip's 9:16 crop" : "Centre crop until the first render finds the pastor"}
      </p>}
    </div>
  );
}

/** The words either side of a cut: those in the clip read dark, those cut off read faint. Click one to cut there. */
function BoundaryWords({ label, words, at, side, onPick }: { label: string; words: Word[]; at: number; side: "start" | "end"; onPick: (t: number) => void }) {
  const { before, after } = useMemo(() => wordsAround(words, at, side, 6), [words, at, side]);
  if (!words.length) return null;
  const word = (w: Word, inside: boolean) => [
    " ",
    <button
      key={`${w.startSeconds}`}
      type="button"
      className={`rounded px-0.5 hover:bg-brand/20 ${inside ? "text-ink" : "text-faint line-through decoration-faint/60"}`}
      title={`Cut ${side === "start" ? "before" : "after"} this word`}
      onClick={() => onPick(cutNextTo(words, w, side))}
    >
      {w.text.trim()}
    </button>,
  ];
  return (
    <div className="text-sm" data-testid={`trim-words-${side}`}>
      <p className="text-xs text-faint">{label}</p>
      <p className="mt-0.5 leading-relaxed">
        {before.map((w) => word(w, side === "end"))}
        <span aria-label={`${label} here`} className="mx-1 inline-block h-4 w-0.5 translate-y-0.5 rounded bg-brand" />
        {after.map((w) => word(w, side === "start"))}
      </p>
    </div>
  );
}

function Timeline({
  duration,
  bounds,
  win,
  time,
  words,
  edges,
  peaks,
  peaksLoading,
  onWindow,
  onScrub,
}: {
  duration: number;
  bounds: { minSeconds: number; maxSeconds: number };
  win: ClipWindow;
  time: number;
  words: Word[];
  edges: { starts: number[]; ends: number[] };
  peaks: { peaksPerSecond: number; peaks: Uint8Array } | null;
  peaksLoading: boolean;
  onWindow: (edge: TrimEdge, w: ClipWindow, final: boolean) => void;
  onScrub: (t: number, final: boolean) => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [viewport, setViewport] = useState(0);
  const [view, setView] = useState<TimelineView | null>(null);
  const viewRef = useRef(view);
  viewRef.current = view;
  const drag = useRef<Drag | null>(null);
  const [snapOff, setSnapOff] = useState(false);
  const sentenceStarts = useMemo(() => toSentences(words.filter((w) => w.text.trim())).map((s) => s.startSeconds), [words]);

  // Width of the viewport; the first measure frames the clip with context either side.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const px = el.clientWidth;
      setViewport(px);
      setView((v) => (v ? zoomAt(v, 1, 0, duration, px) : viewForWindow(win, duration, px)));
    });
    ro.observe(el);
    return () => ro.disconnect();
    // Framed once, on mount: later changes keep the user's zoom.
  }, [duration]);

  // Keep the native scroll position in step with the view (after zooming).
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || !view) return;
    const left = view.scrollSeconds * view.pixelsPerSecond;
    if (Math.abs(el.scrollLeft - left) > 1) el.scrollLeft = left;
  }, [view]);

  // Ctrl/⌘ + wheel and trackpad pinch (Chrome and Firefox send it as ctrl + wheel) zoom at the pointer.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const zoomBy = (factor: number, clientX: number) => {
      const v = viewRef.current;
      if (!v) return;
      setView(zoomAt(v, factor, clientX - el.getBoundingClientRect().left, duration, el.clientWidth));
    };
    const wheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      zoomBy(Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.01)), e.clientX);
    };
    // Safari reports pinch as gesture events instead.
    let lastScale = 1;
    const gestureStart = (e: Event) => {
      e.preventDefault();
      lastScale = 1;
    };
    const gestureChange = (e: Event) => {
      e.preventDefault();
      const g = e as Event & { scale: number; clientX: number };
      zoomBy(g.scale / lastScale, g.clientX);
      lastScale = g.scale;
    };
    el.addEventListener("wheel", wheel, { passive: false });
    el.addEventListener("gesturestart", gestureStart);
    el.addEventListener("gesturechange", gestureChange);
    return () => {
      el.removeEventListener("wheel", wheel);
      el.removeEventListener("gesturestart", gestureStart);
      el.removeEventListener("gesturechange", gestureChange);
    };
  }, [duration]);

  // Ruler, waveform and word ticks for the visible stretch only: a canvas the width of the viewport.
  useEffect(() => {
    const c = canvas.current;
    if (!c || !view || !viewport) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = Math.round(viewport * dpr);
    c.height = Math.round(TRACK * dpr);
    const g = c.getContext("2d");
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawTimeline(g, { view, viewport, duration, bounds, win, words, sentenceStarts, peaks });
  }, [view, viewport, duration, bounds, win, words, sentenceStarts, peaks]);

  if (!duration) return null;
  const pps = view?.pixelsPerSecond ?? 1;
  const limits = zoomLimits(duration, viewport || 1);
  const sliderValue = view ? Math.round((Math.log(pps / limits.min) / Math.log(limits.max / limits.min || 2)) * 1000) : 0;

  const secondsAt = (clientX: number) => {
    const el = scroller.current!;
    return (clientX - el.getBoundingClientRect().left + el.scrollLeft) / pps;
  };
  const begin = (kind: Drag["kind"]) => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { kind, pointerId: e.pointerId, clientX: e.clientX, scrollLeft: scroller.current!.scrollLeft, from: win };
    if (kind === "scrub") onScrub(Math.min(Math.max(secondsAt(e.clientX), 0), duration), false);
  };
  const update = (e: React.PointerEvent, final: boolean) => {
    const d = drag.current;
    if (!d || d.pointerId !== e.pointerId) return;
    setSnapOff(e.altKey);
    const el = scroller.current!;
    // Dragging near either edge scrolls the timeline along.
    const rect = el.getBoundingClientRect();
    if (!final && d.kind !== "scrub") {
      if (e.clientX < rect.left + 32) el.scrollLeft -= 12;
      else if (e.clientX > rect.right - 32) el.scrollLeft += 12;
    }
    if (d.kind === "scrub") {
      onScrub(Math.min(Math.max(secondsAt(e.clientX), 0), duration), final);
    } else {
      const delta = (e.clientX - d.clientX + (el.scrollLeft - d.scrollLeft)) / pps;
      const moved: ClipWindow = {
        startSeconds: d.from.startSeconds + (d.kind === "end" ? 0 : delta),
        endSeconds: d.from.endSeconds + (d.kind === "start" ? 0 : delta),
      };
      const next = e.altKey ? clampWindow(moved, d.kind, bounds) : snapWindow(moved, d.kind, edges, SNAP_PX / pps, bounds);
      onWindow(d.kind, next, final);
    }
    if (final) {
      drag.current = null;
      setSnapOff(false);
    }
  };
  const handlers = { onPointerMove: (e: React.PointerEvent) => update(e, false), onPointerUp: (e: React.PointerEvent) => update(e, true), onPointerCancel: (e: React.PointerEvent) => update(e, true) };

  const handleKeys = (edge: "start" | "end") => (e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 1 : 0.1;
    const dir = e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : e.key === "ArrowRight" || e.key === "ArrowUp" ? 1 : 0;
    if (!dir) return;
    e.preventDefault();
    const w = edge === "start" ? { ...win, startSeconds: win.startSeconds + dir * step } : { ...win, endSeconds: win.endSeconds + dir * step };
    onWindow(edge, clampWindow(w, edge, bounds), true);
  };

  const left = win.startSeconds * pps;
  const width = (win.endSeconds - win.startSeconds) * pps;

  return (
    <div className="space-y-2" data-testid="trim-timeline">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-xs text-faint">
        <p>
          Drag the edges to trim, or the clip to move it. Edges snap to words{snapOff ? " (off while Alt is held)" : "; hold Alt to place them freely"}. Ctrl + scroll
          or pinch to zoom.
        </p>
        <div className="flex items-center gap-2">
          <button type="button" className="btn-ghost px-2.5 py-1 text-xs" onClick={() => viewport && setView(viewForWindow(win, duration, viewport))}>
            Zoom to clip
          </button>
          <label htmlFor="trim-zoom" className="ml-2">
            Zoom
          </label>
          <input
            id="trim-zoom"
            type="range"
            min={0}
            max={1000}
            value={sliderValue}
            className="w-36 accent-brand"
            aria-valuetext={`${formatSpan(viewport / pps)} visible`}
            onChange={(e) => {
              if (!view || !viewport) return;
              const target = limits.min * (limits.max / limits.min) ** (Number(e.target.value) / 1000);
              // Zoom around the clip when it is in view, else around the middle.
              const mid = (win.startSeconds + win.endSeconds) / 2;
              const midPx = (mid - view.scrollSeconds) * pps;
              const anchor = midPx >= 0 && midPx <= viewport ? midPx : viewport / 2;
              setView(zoomAt(view, target / pps, anchor, duration, viewport));
            }}
            data-testid="trim-zoom"
          />
          <span className="w-16 font-mono tabular-nums">{formatSpan(viewport / pps)}</span>
        </div>
      </div>
      <div className="relative">
      {peaksLoading && (
        <div aria-live="polite" className="shimmer pointer-events-none absolute inset-x-0 z-10 flex items-center justify-center text-xs text-faint" style={{ top: RULER, height: WAVE }}>
          Drawing the waveform…
        </div>
      )}
      <div
        ref={scroller}
        className="relative overflow-x-auto overflow-y-hidden rounded-xl bg-black/40 ring-1 ring-line select-none ring-inset [overscroll-behavior-x:contain]"
        onScroll={(e) => {
          const sl = e.currentTarget.scrollLeft;
          setView((v) => (v && Math.abs(v.scrollSeconds * v.pixelsPerSecond - sl) > 1 ? { ...v, scrollSeconds: sl / v.pixelsPerSecond } : v));
        }}
      >
        <div className="relative" style={{ width: Math.max(duration * pps, viewport), height: TRACK }} onPointerDown={begin("scrub")} {...handlers}>
          <canvas ref={canvas} className="sticky left-0 block" style={{ width: viewport, height: TRACK }} aria-hidden />
          {/* The clip: drag its body to move it. */}
          <div
            className="absolute cursor-grab border-y-2 border-brand bg-brand/[0.12] active:cursor-grabbing"
            style={{ left, width, top: RULER, height: WAVE + WORDS }}
            onPointerDown={begin("move")}
            data-testid="trim-region"
          />
          <Handle edge="start" at={left} win={win} onPointerDown={begin("start")} onKeyDown={handleKeys("start")} />
          <Handle edge="end" at={left + width} win={win} onPointerDown={begin("end")} onKeyDown={handleKeys("end")} />
          {/* Playhead. */}
          <div aria-hidden className="pointer-events-none absolute top-0 bottom-0 w-0.5 -translate-x-1/2 bg-cream" style={{ left: time * pps }}>
            <div className="absolute -top-px -left-[4.5px] size-0 border-x-[5.5px] border-t-[8px] border-x-transparent border-t-cream" />
          </div>
        </div>
      </div>
      </div>
    </div>
  );
}

function Handle({
  edge,
  at,
  win,
  onPointerDown,
  onKeyDown,
}: {
  edge: "start" | "end";
  at: number;
  win: ClipWindow;
  onPointerDown: (e: React.PointerEvent) => void;
  onKeyDown: (e: React.KeyboardEvent) => void;
}) {
  const value = edge === "start" ? win.startSeconds : win.endSeconds;
  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label={edge === "start" ? "Clip start" : "Clip end"}
      aria-valuenow={Math.round(value * 10) / 10}
      aria-valuetext={formatTimestamp(value)}
      aria-orientation="horizontal"
      className={`absolute flex w-3.5 cursor-ew-resize items-center justify-center bg-brand outline-offset-2 focus-visible:outline-2 focus-visible:outline-cream ${
        edge === "start" ? "rounded-l-md" : "rounded-r-md"
      }`}
      style={{ left: edge === "start" ? at - 14 : at, top: RULER, height: WAVE + WORDS }}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      data-testid={`trim-handle-${edge}`}
    >
      <span aria-hidden className="h-6 w-0.5 rounded bg-white/80" />
    </div>
  );
}

function formatSpan(seconds: number): string {
  if (!Number.isFinite(seconds)) return "";
  if (seconds < 10) return `${seconds.toFixed(1)} s`;
  if (seconds < 120) return `${Math.round(seconds)} s`;
  return `${Math.round(seconds / 60)} min`;
}

/* Canvas colours: the design tokens in styles.css, for the dark theme. */
const INK = "oklch(0.985 0 0)";
const MUTED = "oklch(0.6 0.006 286)";
const LINE = "oklch(1 0 0 / 0.09)";
const BRAND = "oklch(0.68 0.23 356)";

function drawTimeline(
  g: CanvasRenderingContext2D,
  o: {
    view: TimelineView;
    viewport: number;
    duration: number;
    bounds: { minSeconds: number; maxSeconds: number };
    win: ClipWindow;
    words: Word[];
    sentenceStarts: number[];
    peaks: { peaksPerSecond: number; peaks: Uint8Array } | null;
  },
) {
  const { view, viewport, duration, bounds, win } = o;
  const pps = view.pixelsPerSecond;
  const t0 = view.scrollSeconds;
  const t1 = t0 + viewport / pps;
  const x = (t: number) => (t - t0) * pps;
  g.clearRect(0, 0, viewport, TRACK);

  // Opening and closing clips: outside the sermon, a clip can't go there.
  g.fillStyle = "oklch(1 0 0 / 0.04)";
  if (bounds.minSeconds > t0) g.fillRect(0, RULER, x(bounds.minSeconds), WAVE + WORDS);
  if (bounds.maxSeconds < t1) g.fillRect(x(bounds.maxSeconds), RULER, viewport - x(bounds.maxSeconds), WAVE + WORDS);
  if (x(duration) < viewport) {
    g.fillStyle = "oklch(0 0 0 / 0.35)";
    g.fillRect(x(duration), 0, viewport - x(duration), TRACK);
  }

  // Ruler.
  g.fillStyle = MUTED;
  g.strokeStyle = LINE;
  g.font = "11px Inter, ui-sans-serif, system-ui, sans-serif";
  g.textBaseline = "top";
  const step = rulerStep(pps);
  const minor = step / 5;
  g.beginPath();
  for (let t = Math.floor(t0 / minor) * minor; t <= t1; t += minor) {
    const px = Math.round(x(t)) + 0.5;
    const major = Math.abs(t / step - Math.round(t / step)) < 1e-6;
    g.moveTo(px, major ? 0 : RULER - 5);
    g.lineTo(px, RULER);
    if (major) g.fillText(formatTimestamp(Math.round(t * 100) / 100), px + 4, 6);
  }
  g.moveTo(0, RULER + 0.5);
  g.lineTo(viewport, RULER + 0.5);
  g.moveTo(0, RULER + WAVE + 0.5);
  g.lineTo(viewport, RULER + WAVE + 0.5);
  g.stroke();

  // Waveform: the loudest peak under each pixel column, brand colour inside the clip.
  if (o.peaks) {
    const { peaks, peaksPerSecond } = o.peaks;
    const mid = RULER + WAVE / 2;
    const cols = Math.ceil(Math.min(viewport, x(duration)));
    for (let px = 0; px < cols; px++) {
      const a = Math.floor((t0 + px / pps) * peaksPerSecond);
      const b = Math.max(a + 1, Math.floor((t0 + (px + 1) / pps) * peaksPerSecond));
      let peak = 0;
      for (let i = a; i < b && i < peaks.length; i++) peak = Math.max(peak, peaks[i]!);
      // A square root lifts quiet speech so the shape of each phrase reads.
      const h = Math.max(1, Math.sqrt(peak / 255) * (WAVE / 2 - 6));
      const t = t0 + (px + 0.5) / pps;
      g.fillStyle = t >= win.startSeconds && t < win.endSeconds ? BRAND : "oklch(1 0 0 / 0.28)";
      g.fillRect(px, mid - h, 1, h * 2);
    }
  }

  // Words: sentence starts as tall ticks; words as short ticks, or as text once there is room to read them.
  const top = RULER + WAVE;
  const visible = o.words.filter((w) => w.endSeconds >= t0 && w.startSeconds <= t1 && w.text.trim());
  // About 3 words a second: from 30 px a second most words get a label (ones that would overlap are skipped).
  const roomForText = pps >= 30;
  g.textBaseline = "middle";
  g.font = "12px Inter, ui-sans-serif, system-ui, sans-serif";
  if (roomForText) {
    // Boxes first, then labels, so a box never covers the word before it.
    g.fillStyle = "oklch(1 0 0 / 0.07)";
    for (const w of visible) g.fillRect(x(w.startSeconds), top + 6, Math.max(1, (w.endSeconds - w.startSeconds) * pps - 1), WORDS - 12);
    let lastTextEnd = -Infinity;
    for (const w of visible) {
      const px = x(w.startSeconds) + 2;
      if (px <= lastTextEnd + 4) continue;
      const label = w.text.trim();
      g.fillStyle = w.startSeconds >= win.startSeconds && w.startSeconds < win.endSeconds ? INK : MUTED;
      g.fillText(label, px, top + WORDS / 2);
      lastTextEnd = px + g.measureText(label).width;
    }
  } else {
    g.fillStyle = MUTED;
    for (const w of visible) g.fillRect(Math.round(x(w.startSeconds)), top + WORDS - 10, 1, 6);
  }
  g.fillStyle = INK;
  for (const s of o.sentenceStarts) {
    if (s < t0 || s > t1) continue;
    g.fillRect(Math.round(x(s)), top + 3, 1.5, WORDS - 6);
  }
}
