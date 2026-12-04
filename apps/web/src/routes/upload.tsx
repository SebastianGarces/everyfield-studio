import { type PartsOrder, RECORDING_PARTS, type UploadResult } from "@studio/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { type FormEvent, useRef, useState } from "react";
import { PartOrderList } from "../components/part-order";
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

  return (
    <div className="mx-auto max-w-2xl px-4 py-6 sm:px-8 sm:py-8">
      <Link to="/" className="text-sm text-muted hover:text-ink">
        ← Sermons
      </Link>
      <h1 className="mt-2 text-xl font-semibold tracking-tight">Upload sermon</h1>
      <p className="mt-0.5 text-sm text-muted">Nothing is published. You'll edit and review the sermon first.</p>

      <form onSubmit={onSubmit} className="mt-6 space-y-6 rounded-xl border border-line bg-white p-5">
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
              className="text-sm font-medium text-brand underline-offset-2 hover:underline disabled:text-muted"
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
          <p data-testid="missing-clips-note" className="rounded-lg bg-canvas px-3 py-2 text-sm text-muted">
            {note}
          </p>
        )}

        {busy && (
          <div aria-live="polite">
            <div className="flex justify-between text-sm">
              <span className="font-medium">{PHASE_LABEL[phase]}</span>
              {phase === "uploading" && (
                <span className="text-muted tabular-nums" data-testid="upload-percent">
                  {percent}% · {formatBytes(sent)} of {formatBytes(total)}
                </span>
              )}
            </div>
            <div
              className="mt-2 h-2 overflow-hidden rounded-full bg-canvas"
              role="progressbar"
              aria-label={PHASE_LABEL[phase]}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={phase === "uploading" ? percent : undefined}
            >
              {phase === "uploading" ? (
                <div className="h-full rounded-full bg-brand transition-[width] duration-200" style={{ width: `${percent}%` }} />
              ) : (
                <div className="h-full w-1/3 rounded-full bg-brand/60 motion-safe:animate-pulse" />
              )}
            </div>
          </div>
        )}

        {error && (
          <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
            {error}
          </p>
        )}

        <div className="flex items-center gap-3">
          <button type="submit" className="btn-primary" disabled={busy || raw.length === 0} data-testid="upload-submit">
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
      <p className="text-xs text-muted text-pretty">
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
        className={`mt-1.5 rounded-xl border border-dashed px-4 py-5 text-center transition-colors ${over ? "border-brand bg-brand/5" : "border-line bg-canvas"}`}
      >
        <p className="text-sm font-medium">Drop the video files here</p>
        <p className="mt-0.5 text-xs text-muted">or</p>
        <input
          id="file-raw"
          name="raw"
          type="file"
          multiple
          accept={ACCEPT}
          disabled={disabled}
          onChange={(e) => onPick(Array.from(e.target.files ?? []))}
          className="mx-auto mt-1.5 block max-w-full text-sm file:mr-3 file:rounded-lg file:border file:border-line file:bg-white file:px-3 file:py-1.5 file:text-sm file:font-medium hover:file:bg-canvas"
        />
      </div>
      {picked.length > 0 && (
        <div className="mt-2 text-xs text-muted">
          <p className="tabular-nums" data-testid="recording-picked">
            {picked.length === 1 ? picked[0]!.file.name : `${picked.length} files`} · {formatBytes(total)}
            {picked.length > 1 && " · Studio will put them in order after uploading"}
          </p>
          {picked.length > 1 && (
            <ul className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5">
              {picked.map((p) => (
                <li key={p.uploadId} className="tabular-nums">
                  {p.file.name}
                  {p.result && ` · ${formatDuration(p.result.durationSeconds)}`}
                </li>
              ))}
            </ul>
          )}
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
          className="block max-w-full text-sm file:mr-3 file:rounded-lg file:border file:border-line file:bg-white file:px-3 file:py-1.5 file:text-sm file:font-medium hover:file:bg-canvas"
        />
        {picked && (
          <span className="text-xs text-muted tabular-nums">
            {formatBytes(picked.file.size)}
            {done && ` · ${formatDuration(done.durationSeconds)} · uploaded`}
          </span>
        )}
      </div>
    </div>
  );
}
