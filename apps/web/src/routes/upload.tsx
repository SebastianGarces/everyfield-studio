import { type JobStep, type PartsOrder, RECORDING_PARTS, type UploadResult } from "@studio/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { type FormEvent, useRef, useState } from "react";
import { PartOrderList } from "../components/part-order";
import { Icon, JobProgress } from "../components/ui";
import { churchesQuery, createSermon, joinUploads, orderUploads, uploadFile } from "../lib/api";
import { formatBytes, formatDuration, missingClipsNote } from "../lib/format";

export const Route = createFileRoute("/upload")({
  component: UploadPage,
});

type Slot = "opening" | "closing";
const SLOTS: { key: Slot; label: string; hint: string; required: boolean }[] = [
  { key: "opening", label: "Opening clip", hint: "Optional. Plays before the sermon.", required: false },
  { key: "closing", label: "Closing clip", hint: "Optional. Plays after the sermon.", required: false },
];
const ACCEPT = "video/mp4,video/quicktime,video/x-m4v,video/webm,video/x-matroska,.mp4,.mov,.m4v,.mkv,.webm";

/** The most recent Sunday (today if it is Sunday), as YYYY-MM-DD in local time. */
function lastSunday(): string {
  const d = new Date();
  d.setDate(d.getDate() - d.getDay());
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

interface Picked {
  file: File;
  /** Stable per picked file, so a retried upload replaces the same stored file. */
  uploadId: string;
  sent: number;
  result: UploadResult | null;
}

type Phase = "idle" | "uploading" | "ordering" | "review" | "joining" | "saving";

const PHASE_LABEL: Partial<Record<Phase, string>> = {
  uploading: "Uploading…",
  ordering: "Putting the files in order…",
  joining: "Joining the files…",
  saving: "Checking the video…",
};

function UploadPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const churches = useQuery(churchesQuery);
  const [title, setTitle] = useState("Sunday sermon");
  const [preachedOn, setPreachedOn] = useState(lastSunday);
  /** Sunday's recording: one file, or the several files a camera split it into. */
  const [raw, setRaw] = useState<Picked[]>([]);
  const [files, setFiles] = useState<Partial<Record<Slot, Picked>>>({});
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [detected, setDetected] = useState<PartsOrder | null>(null);
  const [order, setOrder] = useState<string[]>([]);
  /** One join id per order tried, so a retried join returns the file it already made. */
  const joinIds = useRef(new Map<string, string>());
  const abort = useRef<AbortController | null>(null);

  const church = churches.data?.churches[0];
  const busy = phase !== "idle" && phase !== "review";
  const note = missingClipsNote(Boolean(files.opening), Boolean(files.closing));
  const picked = [...raw, ...SLOTS.flatMap((s) => (files[s.key] ? [files[s.key]!] : []))];
  const total = picked.reduce((n, p) => n + p.file.size, 0);
  const sent = picked.reduce((n, p) => n + p.sent, 0);
  const percent = total ? Math.floor((sent / total) * 100) : 0;

  function pick(slot: Slot, file: File | undefined) {
    setError(null);
    setFiles((f) => {
      const next = { ...f };
      if (file) next[slot] = { file, uploadId: crypto.randomUUID(), sent: 0, result: null };
      else delete next[slot];
      return next;
    });
  }

  function pickRaw(list: File[]) {
    setError(null);
    setDetected(null);
    setOrder([]);
    const videos = list.filter((f) => isVideo(f.name));
    if (videos.length < list.length) setError(`Skipped ${list.length - videos.length === 1 ? "a file that isn't" : `${list.length - videos.length} files that aren't`} a video.`);
    if (videos.length > RECORDING_PARTS.max) return setError(`Choose at most ${RECORDING_PARTS.max} files for one recording.`);
    setRaw(videos.map((file) => ({ file, uploadId: crypto.randomUUID(), sent: 0, result: null })));
  }

  /** Upload every file not uploaded yet (a retry skips the ones that finished). */
  async function uploadAll(signal: AbortSignal) {
    const done = new Map<string, UploadResult>();
    const items: { p: Picked; update: (patch: Partial<Picked>) => void }[] = [
      ...raw.map((p) => ({ p, update: (patch: Partial<Picked>) => setRaw((r) => r.map((x) => (x.uploadId === p.uploadId ? { ...x, ...patch } : x))) })),
      ...SLOTS.flatMap(({ key }) => {
        const p = files[key];
        return p ? [{ p, update: (patch: Partial<Picked>) => setFiles((f) => (f[key] ? { ...f, [key]: { ...f[key]!, ...patch } } : f)) }] : [];
      }),
    ];
    for (const { p, update } of items) {
      const result = p.result ?? (await uploadFile(p.uploadId, p.file, (n) => update({ sent: n }), signal));
      update({ result, sent: p.file.size });
      done.set(p.uploadId, result);
    }
    return done;
  }

  async function finish(recording: UploadResult, uploads: Map<string, UploadResult>) {
    if (!recording.hasAudio) throw new Error("Sunday's recording has no sound, so it can't be edited. Choose a recording with audio.");
    setPhase("saving");
    const sermon = await createSermon({
      churchId: church!.id,
      title,
      preachedOn: preachedOn || undefined,
      rawUploadId: recording.uploadId,
      openingUploadId: files.opening ? uploads.get(files.opening.uploadId)?.uploadId : undefined,
      closingUploadId: files.closing ? uploads.get(files.closing.uploadId)?.uploadId : undefined,
    });
    await queryClient.invalidateQueries({ queryKey: ["studio", "overview"] });
    navigate({ to: "/", search: { uploaded: sermon.id } });
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!church) return setError("No church is set up yet. Run bun run db:seed, then reload this page.");
    if (raw.length === 0) return setError("Choose Sunday's recording to upload.");
    setError(null);
    abort.current = new AbortController();
    const signal = abort.current.signal;
    try {
      if (phase === "review") {
        // The pastor confirmed the order: join the files into one recording.
        setPhase("joining");
        const key = order.join(",");
        const joinId = joinIds.current.get(key) ?? crypto.randomUUID();
        joinIds.current.set(key, joinId);
        const joined = await joinUploads(joinId, order, signal);
        return await finish(joined, await uploadAll(signal));
      }
      setPhase("uploading");
      const uploads = await uploadAll(signal);
      if (raw.length === 1) return await finish(uploads.get(raw[0]!.uploadId)!, uploads);
      setPhase("ordering");
      const result = await orderUploads(
        raw.map((p) => ({ uploadId: p.uploadId, name: p.file.name, lastModifiedMs: p.file.lastModified })),
        AbortSignal.any([signal, AbortSignal.timeout(10 * 60_000)]),
      );
      setDetected(result);
      setOrder(result.parts.map((p) => p.uploadId));
      setPhase("review");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setPhase(detected || phase === "review" ? "review" : "idle");
    }
  }

  const reviewing = detected !== null && (phase === "review" || phase === "joining" || phase === "saving");
  const multi = raw.length > 1;
  // The upload as steps, shown the way an edit job is: what is done, what runs now, what comes next.
  const defs = [
    { key: "uploading", label: `Upload ${picked.length > 1 ? `${picked.length} files` : "the video"}` },
    ...(multi ? [{ key: "ordering", label: "Put the files in order" }, { key: "review", label: "You check the order" }, { key: "joining", label: "Join the files" }] : []),
    { key: "saving", label: "Check the video and create the sermon" },
  ];
  const at = defs.findIndex((d) => d.key === phase);
  const steps: JobStep[] = defs.map((d, i) => ({
    key: d.key,
    status: i < at ? "done" : i === at ? "running" : "pending",
    detail: d.key === "uploading" && phase === "uploading" ? `${percent}% · ${formatBytes(sent)} of ${formatBytes(total)}` : null,
  }));

  return (
    <div className="mx-auto grid max-w-6xl gap-8 px-4 py-6 sm:px-8 sm:py-8 lg:grid-cols-[minmax(0,1fr)_380px]">
      <div className="min-w-0">
      <Link to="/" className="btn-ghost -ml-3">
        <Icon name="chevronLeft" />
        Sermons
      </Link>
      <h1 className="mt-3 text-3xl font-semibold tracking-tight">Upload a sermon</h1>
      <p className="mt-1 text-sm text-muted">Nothing is published. You'll edit and review the sermon first.</p>

      <form onSubmit={onSubmit} className="mt-6 space-y-6">
        <div className="panel space-y-6 p-5 sm:p-6">
        <div className="grid gap-4 sm:grid-cols-[1fr_auto]">
          <label className="block">
            <span className="field-label">Title</span>
            <input className="field-input" value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={200} disabled={busy} />
          </label>
          <label className="block">
            <span className="field-label">Preached on</span>
            <input className="field-input" type="date" value={preachedOn} onChange={(e) => setPreachedOn(e.target.value)} disabled={busy} />
          </label>
        </div>

        {reviewing ? (
          <div className="space-y-2">
            <PartOrderList detected={detected} order={order} onChange={setOrder} disabled={busy} />
            <button
              type="button"
              className="btn-ghost -ml-3 text-brand disabled:text-faint"
              disabled={busy}
              onClick={() => {
                setDetected(null);
                setOrder([]);
                setPhase("idle");
              }}
            >
              Choose different files
            </button>
          </div>
        ) : (
          <RecordingField picked={raw} disabled={busy} onPick={pickRaw} />
        )}

        <div className="space-y-4">
          {SLOTS.map((s) => (
            <FileField key={s.key} slot={s} picked={files[s.key]} disabled={busy || reviewing} onPick={(f) => pick(s.key, f)} />
          ))}
        </div>

        {note && (
          <p data-testid="missing-clips-note" className="note-muted">
            {note}
          </p>
        )}
        </div>

        {busy && (
          <div className="lg:hidden">
            <UploadProgress defs={defs} steps={steps} percent={phase === "uploading" ? percent : null} />
          </div>
        )}

        {error && (
          <p role="alert" className="note-danger">
            {error}
          </p>
        )}

        <div className="flex items-center gap-3">
          <button type="submit" className="btn-create px-6 py-2.5 text-[15px]" disabled={busy || raw.length === 0} data-testid="upload-submit">
            <Icon name={phase === "review" ? "check" : "upload"} />
            {phase === "review" ? `Join ${order.length} files and continue` : busy ? (PHASE_LABEL[phase] ?? "Uploading…") : "Upload"}
          </button>
          {phase === "uploading" && (
            <button type="button" className="btn-secondary" onClick={() => abort.current?.abort()}>
              Cancel upload
            </button>
          )}
        </div>
      </form>
      </div>

      <aside className="hidden lg:block">
        <div className="sticky top-8 space-y-4">
          {busy || reviewing ? (
            <UploadProgress defs={defs} steps={steps} percent={phase === "uploading" ? percent : null} />
          ) : (
            <WhatHappens />
          )}
        </div>
      </aside>
    </div>
  );
}

/** The upload's steps with the byte progress where there is one. */
function UploadProgress({ defs, steps, percent }: { defs: { key: string; label: string }[]; steps: JobStep[]; percent: number | null }) {
  const [since] = useState(() => new Date().toISOString());
  const current = steps.find((x) => x.status === "running");
  return (
    <div className="space-y-3" data-testid="upload-progress">
      <JobProgress
        title={current?.key === "uploading" ? "Uploading" : current?.key === "review" || !current ? "Check the order" : (defs.find((d) => d.key === current.key)?.label ?? "Working")}
        defs={defs}
        steps={steps}
        status={current ? "running" : "queued"}
        since={since}
        attempts={0}
        lastError={null}
        footer={
          percent != null ? (
            <div>
              <div
                className="h-2 overflow-hidden rounded-full bg-white/10"
                role="progressbar"
                aria-label="Upload"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent}
              >
                <div className="grain bg-ember h-full rounded-full transition-[width] duration-200 ease-linear" style={{ width: `${percent}%` }} />
              </div>
              <p className="mt-2 font-mono text-xs text-muted tabular-nums" data-testid="upload-percent">
                {percent}%
              </p>
            </div>
          ) : (
            <p className="text-xs text-muted">Keep this tab open until the sermon is created.</p>
          )
        }
      />
    </div>
  );
}

function WhatHappens() {
  const rows: [string, string][] = [
    ["Upload", "The full service video, straight from the camera. Split files are fine."],
    ["Edit", "Studio finds the sermon, shortens long pauses and evens the sound."],
    ["Clips", "Studio picks the strongest moments and frames them in 9:16 with captions."],
    ["Review", "You check everything side by side, then publish when you're ready."],
  ];
  return (
    <div className="grain grain-soft relative overflow-hidden rounded-2xl bg-surface p-6 ring-1 ring-line ring-inset">
      <div className="aurora opacity-60" />
      <h2 className="font-semibold">What happens next</h2>
      <ol className="mt-4 space-y-4">
        {rows.map(([k, v], i) => (
          <li key={k} className="flex gap-3">
            <span className="grid size-6 shrink-0 place-items-center rounded-full bg-white/10 font-mono text-xs">{i + 1}</span>
            <span className="text-sm">
              <span className="font-medium">{k}</span>
              <span className="mt-0.5 block text-ink/70">{v}</span>
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

const VIDEO_EXT = /\.(mp4|mov|m4v|mkv|webm)$/i;
const isVideo = (name: string) => VIDEO_EXT.test(name);

/** Sunday's recording: pick or drop one file, or every file the camera split it into. */
function RecordingField({ picked, disabled, onPick }: { picked: Picked[]; disabled: boolean; onPick: (files: File[]) => void }) {
  const [over, setOver] = useState(false);
  const total = picked.reduce((n, p) => n + p.file.size, 0);
  return (
    <div>
      <label htmlFor="file-raw" className="field-label">
        Sunday's recording
      </label>
      <p className="mt-0.5 text-xs text-muted text-pretty">
        The full service video. If the camera split it into several files, add them all, in any order: Studio puts them in order and joins them.
      </p>
      <div
        data-testid="recording-drop"
        onDragOver={(e) => {
          e.preventDefault();
          if (!disabled) setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          if (!disabled) onPick(Array.from(e.dataTransfer.files));
        }}
        className={`mt-2 rounded-2xl border border-dashed px-4 py-10 text-center transition-colors duration-150 ${over ? "border-brand bg-brand/[0.08]" : "border-line-strong bg-white/[0.02]"}`}
      >
        <span className="mx-auto grid size-12 place-items-center rounded-full bg-white/[0.07] text-muted">
          <Icon name="upload" className="size-5" />
        </span>
        <p className="mt-3 text-sm font-medium">Drop the video files here</p>
        <p className="mt-0.5 text-xs text-faint">or</p>
        <input
          id="file-raw"
          name="raw"
          type="file"
          multiple
          accept={ACCEPT}
          disabled={disabled}
          onChange={(e) => onPick(Array.from(e.target.files ?? []))}
          className="mx-auto mt-2 block max-w-full text-sm text-muted"
        />
      </div>
      {picked.length > 0 && (
        <div className="mt-3 text-xs text-muted">
          {picked.length > 1 && (
            <p className="tabular-nums">
              {picked.length} files · {formatBytes(total)} · Studio will put them in order after uploading
            </p>
          )}
          <ul className="mt-2 space-y-1.5" data-testid="recording-picked">
            {picked.map((p) => {
              const pct = Math.floor((p.sent / Math.max(1, p.file.size)) * 100);
              return (
                <li key={p.uploadId} className="rounded-xl bg-white/[0.04] px-3 py-2 ring-1 ring-line ring-inset">
                  <div className="flex items-center justify-between gap-3 font-mono">
                    <span className="truncate text-ink">{p.file.name}</span>
                    <span className="shrink-0 tabular-nums">
                      {p.result ? `${formatDuration(p.result.durationSeconds)} · uploaded` : p.sent > 0 ? `${pct}%` : formatBytes(p.file.size)}
                    </span>
                  </div>
                  {p.sent > 0 && !p.result && (
                    <div aria-hidden className="mt-1.5 h-1 overflow-hidden rounded-full bg-white/10">
                      <div className="bg-ember h-full rounded-full transition-[width] duration-200 ease-linear" style={{ width: `${pct}%` }} />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}

function FileField({
  slot,
  picked,
  disabled,
  onPick,
}: {
  slot: (typeof SLOTS)[number];
  picked: Picked | undefined;
  disabled: boolean;
  onPick: (f: File | undefined) => void;
}) {
  const id = `file-${slot.key}`;
  const done = picked?.result;
  return (
    <div>
      <label htmlFor={id} className="field-label">
        {slot.label}
        {!slot.required && <span className="font-normal text-muted"> (optional)</span>}
      </label>
      <p className="text-xs text-muted">{slot.hint}</p>
      <div className="mt-1.5 flex flex-wrap items-center gap-3">
        <input
          id={id}
          name={slot.key}
          type="file"
          accept={ACCEPT}
          disabled={disabled}
          required={slot.required}
          onChange={(e) => onPick(e.target.files?.[0])}
          className="block max-w-full text-sm text-muted"
        />
        {picked && (
          <span className="font-mono text-xs text-muted tabular-nums">
            {formatBytes(picked.file.size)}
            {done && ` · ${formatDuration(done.durationSeconds)} · uploaded`}
          </span>
        )}
      </div>
    </div>
  );
}
