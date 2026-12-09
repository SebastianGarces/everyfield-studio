import type { JobStep, JobSummary, StepStatus } from "@studio/shared";
import { type ReactNode, useEffect, useState } from "react";

/* ------------------------------------------------------------------ icons */

const ICONS = {
  play: "M7 4.5v15l12-7.5-12-7.5Z",
  pause: "M7 5h3.5v14H7zM13.5 5H17v14h-3.5z",
  upload: "M12 16V4m0 0-4.5 4.5M12 4l4.5 4.5M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3",
  sparkle: "M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3Zm6.5 11 .8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8.8-2.2Z",
  scissors: "M6 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm0 12a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM8.1 7.9 20 18M8.1 16.1 20 6",
  captions: "M3 6.5A2.5 2.5 0 0 1 5.5 4h13A2.5 2.5 0 0 1 21 6.5v11a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5v-11ZM10.5 10.2a2.5 2.5 0 1 0 0 3.6M17.5 10.2a2.5 2.5 0 1 0 0 3.6",
  pen: "M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4Zm9.5-13.5 4 4",
  download: "M12 4v12m0 0-4.5-4.5M12 16l4.5-4.5M4 20h16",
  copy: "M9 9V5.5A1.5 1.5 0 0 1 10.5 4h8A1.5 1.5 0 0 1 20 5.5v8a1.5 1.5 0 0 1-1.5 1.5H15M5.5 9h8A1.5 1.5 0 0 1 15 10.5v8a1.5 1.5 0 0 1-1.5 1.5h-8A1.5 1.5 0 0 1 4 18.5v-8A1.5 1.5 0 0 1 5.5 9Z",
  trash: "M4 7h16M10 11v6m4-6v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3",
  check: "m5 12.5 4.5 4.5L19 7.5",
  x: "M6 6l12 12M18 6 6 18",
  film: "M4 5.5A1.5 1.5 0 0 1 5.5 4h13A1.5 1.5 0 0 1 20 5.5v13a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5v-13ZM8 4v16M16 4v16M4 9h4m8 0h4M4 15h4m8 0h4",
  columns: "M4 5.5A1.5 1.5 0 0 1 5.5 4h13A1.5 1.5 0 0 1 20 5.5v13a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5v-13ZM12 4v16",
  send: "M4 12 20 4l-6 16-3-7-7-1Z",
  chevronLeft: "M15 5l-7 7 7 7",
  library: "M5 4v16M10 4v16M15 4.5l4.5 15",
  loop: "M17 3l3 3-3 3M4 11V9a3 3 0 0 1 3-3h13M7 21l-3-3 3-3m16 -2v2a3 3 0 0 1-3 3H4",
  waveform: "M4 10v4M8 7v10M12 4v16M16 8v8M20 11v2",
  plug: "M9 3v5m6-5v5M6 8h12v3a6 6 0 0 1-12 0V8Zm6 9v4",
  sliders: "M4 7h10m4 0h2M4 17h4m4 0h8M14 5v4M8 15v4",
  mic: "M12 4a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V7a3 3 0 0 0-3-3Zm-6.5 8a6.5 6.5 0 0 0 13 0M12 18.5V21",
  camera: "M4 8.5A2.5 2.5 0 0 1 6.5 6h11A2.5 2.5 0 0 1 20 8.5v9a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 17.5v-9ZM12 16a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm4.5-6.5h.01",
  note: "M9 18V6l10-2v12M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0Zm10-2a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z",
  external: "M14 4h6v6M20 4l-9 9M18 14v4.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10",
  home: "M4 11 12 4l8 7v8.5a.5.5 0 0 1-.5.5H15v-6H9v6H4.5a.5.5 0 0 1-.5-.5Z",
} as const;

export type IconName = keyof typeof ICONS;

export function Icon({ name, className = "size-4" }: { name: IconName; className?: string }) {
  const filled = name === "play" || name === "pause" || name === "sparkle";
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      className={`shrink-0 ${className}`}
      fill={filled ? "currentColor" : "none"}
      stroke={filled ? "none" : "currentColor"}
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={ICONS[name]} />
    </svg>
  );
}

/* ------------------------------------------------------------- covers */

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/**
 * A sermon's cover: two hues from the ember family, placed by the sermon's id so every sermon keeps its own
 * art. Always rendered with grain.
 */
export function coverStyle(id: string): React.CSSProperties {
  const h = hash(id);
  // Warm first (orange, red, pink), with the cooler accents Suno's covers use now and then (indigo, teal).
  const HUES = [45, 30, 10, 356, 340, 320, 45, 20, 270, 190];
  const a = HUES[h % HUES.length]!;
  const b = (a + 25 + ((h >> 8) % 40)) % 360;
  const x = 20 + ((h >> 16) % 60);
  const y = 20 + ((h >> 22) % 60);
  return {
    backgroundImage: `radial-gradient(120% 120% at ${x}% ${y}%, oklch(0.78 0.16 ${b}) 0%, oklch(0.58 0.2 ${a}) 45%, oklch(0.22 0.05 ${a}) 100%)`,
  };
}

export function Cover({ id, className = "", children }: { id: string; className?: string; children?: ReactNode }) {
  return (
    <div className={`grain overflow-hidden ${className}`} style={coverStyle(id)}>
      {children}
    </div>
  );
}

/* --------------------------------------------------------------- jobs */

export interface StepDef {
  key: string;
  label: string;
}

/** Seconds from `since` to `until` (a finished job), or to now, ticking once a second while running. */
export function useElapsed(since: string | null, running: boolean, until: string | null = null): number | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [running]);
  if (!since) return null;
  const end = until ? new Date(until).getTime() : now;
  return Math.max(0, Math.round((end - new Date(since).getTime()) / 1000));
}

export function formatElapsed(s: number | null): string {
  if (s == null) return "";
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m`;
  return m > 0 ? `${m}m ${String(s % 60).padStart(2, "0")}s` : `${s}s`;
}

const statusOf = (steps: JobStep[], key: string): { status: StepStatus; detail: string | null } =>
  steps.find((x) => x.key === key) ?? { status: "pending", detail: null };

/**
 * One segment per step: finished ones filled with the gradient, the running one sweeping, the rest dim.
 * It never pretends to know a percentage it does not have.
 */
export function StepMeter({ defs, steps, className = "" }: { defs: readonly StepDef[]; steps: JobStep[]; className?: string }) {
  return (
    <div className={`flex gap-1 ${className}`} aria-hidden>
      {defs.map((d) => {
        const st = statusOf(steps, d.key).status;
        return (
          <span
            key={d.key}
            className={`h-1.5 flex-1 overflow-hidden rounded-full ${
              st === "done" || st === "skipped"
                ? "bg-ember"
                : st === "running"
                  ? "shimmer bg-white/25"
                  : st === "failed"
                    ? "bg-danger"
                    : "bg-white/10"
            }`}
          />
        );
      })}
    </div>
  );
}

/**
 * A long action, shown the way a generation is: a glowing card that names what is happening now, how long it has
 * run, every step with its state, and what comes next. `hero` fills a stage; `compact` sits in a panel.
 */
export function JobProgress({
  title,
  defs,
  steps,
  status,
  since,
  until = null,
  attempts,
  lastError,
  variant = "compact",
  footer,
  testId,
}: {
  title: string;
  defs: readonly StepDef[];
  steps: JobStep[];
  status: JobSummary["status"];
  since: string | null;
  /** When the job finished: the clock stops there. */
  until?: string | null;
  attempts: number;
  lastError: string | null;
  variant?: "hero" | "compact";
  footer?: ReactNode;
  testId?: string;
}) {
  const running = status === "queued" || status === "running";
  const elapsed = useElapsed(since, running, running ? null : until);
  const failed = status === "failed" || status === "cancelled";
  const current = defs.find((d) => statusOf(steps, d.key).status === "running") ?? defs.find((d) => statusOf(steps, d.key).status === "pending");
  const currentDetail = current ? statusOf(steps, current.key).detail : null;
  const done = defs.filter((d) => ["done", "skipped"].includes(statusOf(steps, d.key).status)).length;
  const retrying = status === "queued" && attempts > 0;
  const hero = variant === "hero";

  return (
    <section
      aria-label={title}
      data-testid={testId}
      className={`grain grain-soft relative overflow-hidden rounded-2xl ring-1 ring-line ring-inset ${hero ? "bg-surface p-6 sm:p-8" : "bg-surface p-5"}`}
    >
      {!failed && <div className="aurora motion-safe:animate-drift opacity-70" />}
      <div className="relative z-[2]">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="flex items-center gap-2 text-xs font-medium tracking-wide text-muted uppercase">
              {running && <span aria-hidden className="size-1.5 rounded-full bg-brand motion-safe:animate-pulse" />}
              {failed ? "Stopped" : status === "queued" && !retrying ? "Waiting to start" : running ? `Step ${Math.min(done + 1, defs.length)} of ${defs.length}` : "Done"}
            </p>
            <h2 className={`mt-1 font-semibold tracking-tight text-balance ${hero ? "text-2xl sm:text-3xl" : "text-lg"}`}>{title}</h2>
          </div>
          {elapsed != null && (running || (failed && until)) && (
            <p className="rounded-full bg-black/30 px-2.5 py-1 text-xs text-muted tabular-nums ring-1 ring-line ring-inset" aria-label={running ? `Running for ${formatElapsed(elapsed)}` : `Ran for ${formatElapsed(elapsed)}`}>
              {formatElapsed(elapsed)}
            </p>
          )}
        </div>

        {running && current && (
          <p className="mt-3 text-sm text-ink" aria-live="polite">
            {current.label}…{currentDetail && <span className="text-muted tabular-nums"> {currentDetail}</span>}
          </p>
        )}

        <StepMeter defs={defs} steps={steps} className="mt-4" />

        <ol className={`mt-4 grid gap-x-6 gap-y-1.5 text-sm ${hero ? "sm:grid-cols-2" : ""}`}>
          {defs.map((d) => {
            const st = statusOf(steps, d.key);
            return (
              <li key={d.key} className="flex min-w-0 items-start gap-2.5" data-step={d.key} data-status={st.status}>
                <StepGlyph status={st.status} />
                <span className={`min-w-0 ${st.status === "pending" ? "text-faint" : st.status === "running" ? "text-ink" : "text-muted"}`}>
                  {d.label}
                  <span className="sr-only"> ({st.status})</span>
                  {st.detail && st.status !== "running" && st.status !== "failed" && <span className="text-faint tabular-nums"> · {st.detail}</span>}
                </span>
              </li>
            );
          })}
        </ol>

        {retrying && <p className="note-warn mt-4">The last try failed ({lastError}). Trying again shortly.</p>}
        {failed && (
          <p role="alert" className="note-danger mt-4">
            {lastError ?? "Something went wrong."}
          </p>
        )}
        {footer && <div className="mt-4">{footer}</div>}
      </div>
    </section>
  );
}

function StepGlyph({ status }: { status: StepStatus }) {
  if (status === "done") return <span className="mt-0.5 grid size-4 shrink-0 place-items-center rounded-full bg-ember text-canvas"><Icon name="check" className="size-3" /></span>;
  if (status === "failed") return <span className="mt-0.5 grid size-4 shrink-0 place-items-center rounded-full bg-danger text-canvas"><Icon name="x" className="size-3" /></span>;
  if (status === "running")
    return (
      <span aria-hidden className="relative mt-0.5 grid size-4 shrink-0 place-items-center">
        <span className="absolute inset-0 rounded-full border-2 border-white/15 border-t-brand motion-safe:animate-spin" />
      </span>
    );
  return <span aria-hidden className={`mt-0.5 size-4 shrink-0 rounded-full border ${status === "skipped" ? "border-dashed border-faint" : "border-white/15"}`} />;
}

/** One line for a small job in a panel: a spinner, the step, its detail, and how long it has run. */
export function JobLine({ label, detail, since, running }: { label: string; detail?: string | null; since: string | null; running: boolean }) {
  const elapsed = useElapsed(since, running);
  return (
    <div className="shimmer flex items-center gap-2.5 rounded-xl bg-white/[0.05] px-3.5 py-2.5 text-sm ring-1 ring-line ring-inset" aria-live="polite">
      <span aria-hidden className="size-4 shrink-0 rounded-full border-2 border-white/15 border-t-brand motion-safe:animate-spin" />
      <span className="min-w-0 flex-1">
        {label}
        {detail && <span className="text-muted tabular-nums"> · {detail}</span>}
      </span>
      {elapsed != null && <span className="text-xs text-faint tabular-nums">{formatElapsed(elapsed)}</span>}
    </div>
  );
}

/* ------------------------------------------------------------- tabs */

export function Tabs<T extends string>({
  value,
  options,
  onChange,
  label,
  compact = false,
}: {
  value: T;
  options: readonly { value: T; label: string; icon?: IconName; testId?: string }[];
  onChange: (v: T) => void;
  label: string;
  /** Many tabs: on a phone, labels only with tighter padding, so every tab fits a 390 px screen without scrolling. */
  compact?: boolean;
}) {
  return (
    <div role="tablist" aria-label={label} className="inline-flex max-w-full gap-1 overflow-x-auto rounded-full bg-white/[0.05] p-1 ring-1 ring-line [scrollbar-width:none] ring-inset">
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="tab"
            aria-selected={on}
            data-testid={o.testId}
            onClick={() => onChange(o.value)}
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-full py-1.5 text-sm font-medium whitespace-nowrap transition-[background-color,color] duration-150 ${
              compact ? "px-2.5 sm:px-3.5" : "px-3.5"
            } ${on ? "bg-ink text-canvas" : "text-muted hover:text-ink"}`}
          >
            {o.icon && <Icon name={o.icon} className={compact ? "hidden size-3.5 sm:block" : "size-3.5"} />}
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** Copies `text` (a clip's post text, a podcast episode's title or show notes) for pasting elsewhere. */
export function CopyButton({ text, testId = "clip-copy-caption", label = "Copy" }: { text: string; testId?: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="btn-ghost px-2.5 py-1 text-xs"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        } catch {
          setCopied(false);
        }
      }}
      data-testid={testId}
      aria-label={copied ? undefined : label}
    >
      <Icon name={copied ? "check" : "copy"} className="size-3.5" />
      <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
    </button>
  );
}
