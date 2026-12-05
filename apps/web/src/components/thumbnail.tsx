import { type SermonDetail, THUMBNAIL_RULES } from "@studio/shared";
import { useMutation } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { removeThumbnail, retryThumbnail, thumbnailFromFrame, uploadThumbnail } from "../lib/api";
import { formatTimestamp } from "../lib/format";
import { useRefresh } from "./publishing";
import { Icon } from "./ui";

const MB2 = `${THUMBNAIL_RULES.maxBytes / 1024 / 1024} MB`;

/** The same checks the API makes, in the browser, so a wrong image is refused before it uploads. */
async function imageProblem(file: File): Promise<string | null> {
  if (file.type !== "image/jpeg" && file.type !== "image/png") return "Use a JPG or PNG image.";
  if (file.size > THUMBNAIL_RULES.maxBytes) return `The image is over ${MB2}. YouTube takes thumbnails up to ${MB2}.`;
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const { naturalWidth: w, naturalHeight: h } = img;
    if (Math.abs(w / h / THUMBNAIL_RULES.ratio - 1) > THUMBNAIL_RULES.ratioTolerance) return `The image is ${w}×${h}. YouTube thumbnails are 16:9, like 1280×720.`;
    if (w < THUMBNAIL_RULES.minWidth) return `The image is ${w}×${h}. YouTube needs at least ${THUMBNAIL_RULES.minWidth} px wide; 1280×720 is best.`;
    return null;
  } catch {
    return "That file isn't an image Studio can read. Use a JPG or PNG.";
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * The sermon's custom YouTube thumbnail, chosen before Post: a frame of the edited sermon (scrub, then Use this
 * frame) or an uploaded JPG/PNG. YouTube gets it right after the video uploads.
 */
export function ThumbnailPicker({ s, disabled }: { s: SermonDetail; disabled?: boolean }) {
  const refresh = useRefresh(s.id);
  const thumb = s.publishing.youtube.thumbnail;
  const [mode, setMode] = useState<"frame" | "upload">("frame");
  const [picking, setPicking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [at, setAt] = useState(thumb?.frameSeconds ?? 0);
  // Where the scrubber opens. Fixed for the life of the picker: changing `src` while scrubbing would reload the video.
  const [start] = useState(thumb?.frameSeconds ?? 0);
  const done = { onSuccess: () => setPicking(false), onSettled: refresh };
  const frame = useMutation({ mutationFn: (t: number) => thumbnailFromFrame(s.id, s.editRevision, t), ...done });
  const upload = useMutation({ mutationFn: (f: File) => uploadThumbnail(s.id, f), ...done });
  const remove = useMutation({ mutationFn: () => removeThumbnail(s.id), onSettled: refresh });
  const busy = frame.isPending || upload.isPending || remove.isPending;
  const error = problem ?? (frame.error ?? upload.error ?? remove.error)?.message ?? null;

  return (
    <div className="space-y-2.5" data-testid="thumbnail-picker">
      <div className="flex items-baseline justify-between gap-3">
        <span className="field-label">Thumbnail</span>
        {thumb && !picking && (
          <button type="button" className="text-xs text-muted underline-offset-2 hover:text-ink hover:underline" onClick={() => remove.mutate()} disabled={disabled || busy}>
            Remove
          </button>
        )}
      </div>

      {!picking ? (
        <div className="flex items-center gap-3">
          <div className="relative aspect-video w-40 shrink-0 overflow-hidden rounded-lg bg-black/40 ring-1 ring-line">
            {thumb ? (
              <img src={thumb.url} alt="Thumbnail for the YouTube post" className="size-full object-cover" data-testid="thumbnail-preview" />
            ) : (
              <span className="grid size-full place-items-center px-2 text-center text-[11px] text-faint">YouTube picks one</span>
            )}
          </div>
          <div className="min-w-0 space-y-1.5">
            <p className="text-xs text-muted">
              {thumb ? (thumb.frameSeconds != null ? `Frame at ${formatTimestamp(thumb.frameSeconds)} of the edit.` : "Your image.") : "No thumbnail chosen: YouTube picks a frame."}
            </p>
            <button type="button" className="btn-secondary" onClick={() => setPicking(true)} disabled={disabled || busy} data-testid="thumbnail-choose">
              {thumb ? "Change" : "Choose a thumbnail"}
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-3 rounded-xl bg-white/[0.03] p-3 ring-1 ring-line ring-inset">
          <div role="tablist" aria-label="Thumbnail source" className="inline-flex gap-1 rounded-full bg-white/[0.05] p-1 ring-1 ring-line ring-inset">
            {(["frame", "upload"] as const).map((m) => (
              <button
                key={m}
                type="button"
                role="tab"
                aria-selected={mode === m}
                className={`rounded-full px-3 py-1 text-xs font-medium ${mode === m ? "bg-cream text-canvas" : "text-muted hover:text-ink"}`}
                onClick={() => {
                  setMode(m);
                  setProblem(null);
                }}
                data-testid={`thumbnail-mode-${m}`}
              >
                {m === "frame" ? "Pick a frame" : "Upload an image"}
              </button>
            ))}
          </div>
          {mode === "frame" ? (
            <div className="space-y-2">
              {s.masterUrl && (
                <video
                  ref={video}
                  src={`${s.masterUrl}#t=${start}`}
                  controls
                  muted
                  playsInline
                  preload="metadata"
                  className="aspect-video w-full rounded-lg bg-black"
                  onTimeUpdate={(e) => setAt(e.currentTarget.currentTime)}
                  onSeeked={(e) => setAt(e.currentTarget.currentTime)}
                  aria-label="The edited sermon: scrub to the frame you want"
                  data-testid="thumbnail-scrubber"
                />
              )}
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" className="btn-primary" onClick={() => frame.mutate(video.current?.currentTime ?? at)} disabled={busy || !s.masterUrl} data-testid="thumbnail-use-frame">
                  {frame.isPending ? "Making the thumbnail…" : `Use this frame (${formatTimestamp(at)})`}
                </button>
                <button type="button" className="btn-ghost" onClick={() => setPicking(false)}>
                  Cancel
                </button>
              </div>
              <p className="text-xs text-faint">Scrub to a frame, pause, then use it. It becomes a 1280×720 JPG.</p>
            </div>
          ) : (
            <div className="space-y-2">
              <label className="block text-xs text-muted">
                JPG or PNG, 16:9 (1280×720 is best), up to {MB2}.
                <input
                  type="file"
                  accept="image/jpeg,image/png"
                  className="mt-2 block w-full text-sm text-muted"
                  disabled={busy}
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    e.target.value = "";
                    if (!file) return;
                    const p = await imageProblem(file);
                    setProblem(p);
                    if (!p) upload.mutate(file);
                  }}
                  data-testid="thumbnail-file"
                />
              </label>
              {upload.isPending && <p className="text-xs text-muted">Uploading…</p>}
              <button type="button" className="btn-ghost" onClick={() => setPicking(false)}>
                Cancel
              </button>
            </div>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="text-xs text-danger" data-testid="thumbnail-error">
          {error}
        </p>
      )}
    </div>
  );
}

/** After posting: whether YouTube took the thumbnail, and if not, why and Try again. The video is up either way. */
export function ThumbnailResult({ s }: { s: SermonDetail }) {
  const refresh = useRefresh(s.id);
  const result = s.publishing.youtube.thumbnailResult;
  const retry = useMutation({ mutationFn: () => retryThumbnail(s.id), onSettled: refresh });
  if (!result) return null;
  if (result.applied) {
    return (
      <p className="flex items-center gap-1.5 text-xs text-muted" data-testid="thumbnail-applied">
        <Icon name="check" className="size-3.5 text-ok" /> Custom thumbnail set on YouTube.
      </p>
    );
  }
  return (
    <div className="note-warn" role="status" data-testid="thumbnail-not-applied">
      <p>{result.error}</p>
      <p className="mt-1 text-xs opacity-80">The video is published either way.</p>
      <button type="button" className="mt-2 font-medium underline underline-offset-2" onClick={() => retry.mutate()} disabled={retry.isPending} data-testid="thumbnail-retry">
        {retry.isPending ? "Trying…" : "Try the thumbnail again"}
      </button>
      {retry.error && <p className="mt-1 text-xs">{retry.error.message}</p>}
    </div>
  );
}
