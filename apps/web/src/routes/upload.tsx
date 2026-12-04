import type { UploadResult } from "@studio/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { type FormEvent, useRef, useState } from "react";
import { churchesQuery, createSermon, uploadFile } from "../lib/api";
import { formatBytes, formatDuration, missingClipsNote } from "../lib/format";

export const Route = createFileRoute("/upload")({
  component: UploadPage,
});

type Slot = "raw" | "opening" | "closing";
const SLOTS: { key: Slot; label: string; hint: string; required: boolean }[] = [
  { key: "raw", label: "Sunday's recording", hint: "The full service video. Studio finds the sermon in it.", required: true },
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

function UploadPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const churches = useQuery(churchesQuery);
  const [title, setTitle] = useState("Sunday sermon");
  const [preachedOn, setPreachedOn] = useState(lastSunday);
  const [files, setFiles] = useState<Partial<Record<Slot, Picked>>>({});
  const [phase, setPhase] = useState<"idle" | "uploading" | "saving">("idle");
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);

  const church = churches.data?.churches[0];
  const busy = phase !== "idle";
  const note = missingClipsNote(Boolean(files.opening), Boolean(files.closing));
  const picked = SLOTS.flatMap((s) => (files[s.key] ? [files[s.key]!] : []));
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

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!church) return setError("No church is set up yet. Run bun run db:seed, then reload this page.");
    if (!files.raw) return setError("Choose Sunday's recording to upload.");
    setError(null);
    setPhase("uploading");
    abort.current = new AbortController();
    try {
      const results: Partial<Record<Slot, UploadResult>> = {};
      for (const { key } of SLOTS) {
        const p = files[key];
        if (!p) continue;
        if (p.result) {
          results[key] = p.result; // already uploaded on an earlier try
          continue;
        }
        const update = (patch: Partial<Picked>) => setFiles((f) => (f[key] ? { ...f, [key]: { ...f[key]!, ...patch } } : f));
        const result = await uploadFile(p.uploadId, p.file, (n) => update({ sent: n }), abort.current.signal);
        update({ result, sent: p.file.size });
        results[key] = result;
      }
      if (!results.raw!.hasAudio) throw new Error("Sunday's recording has no sound, so it can't be edited. Choose a recording with audio.");
      setPhase("saving");
      const sermon = await createSermon({
        churchId: church.id,
        title,
        preachedOn: preachedOn || undefined,
        rawUploadId: results.raw!.uploadId,
        openingUploadId: results.opening?.uploadId,
        closingUploadId: results.closing?.uploadId,
      });
      await queryClient.invalidateQueries({ queryKey: ["studio", "overview"] });
      navigate({ to: "/", search: { uploaded: sermon.id } });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setPhase("idle");
    }
  }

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

        <div className="space-y-4">
          {SLOTS.map((s) => (
            <FileField key={s.key} slot={s} picked={files[s.key]} disabled={busy} onPick={(f) => pick(s.key, f)} />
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
              <span className="font-medium">{phase === "saving" ? "Checking the video…" : "Uploading…"}</span>
              <span className="text-muted tabular-nums" data-testid="upload-percent">
                {percent}% · {formatBytes(sent)} of {formatBytes(total)}
              </span>
            </div>
            <div
              className="mt-2 h-2 overflow-hidden rounded-full bg-canvas"
              role="progressbar"
              aria-label="Upload progress"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent}
            >
              <div className="h-full rounded-full bg-brand transition-[width] duration-200" style={{ width: `${percent}%` }} />
            </div>
          </div>
        )}

        {error && (
          <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
            {error}
          </p>
        )}

        <div className="flex items-center gap-3">
          <button type="submit" className="btn-primary" disabled={busy || !files.raw}>
            {busy ? "Uploading…" : "Upload"}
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
