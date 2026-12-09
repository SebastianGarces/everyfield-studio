import {
  AiUsageSummary,
  CaptionPreview,
  ChurchBranding,
  type SaveBrandingInput,
  type SaveClipLookInput,
  ChurchDetail,
  ChurchListResponse,
  DeleteChurchResult,
  ClipSummary,
  ConnectionsResponse,
  type CreateSermonInput,
  HealthResponse,
  JobSummary,
  JoinResult,
  type OrderPartsInput,
  type PostClipYouTubeRequest,
  type PublishYouTubeRequest,
  PartsOrder,
  SermonDetail,
  SermonListResponse,
  SermonSummary,
  type StartEditInput,
  TranscriptResponse,
  type TrimClipInput,
  UploadResult,
  WaveformResponse,
} from "@studio/shared";
import { queryOptions } from "@tanstack/react-query";
import { createIsomorphicFn } from "@tanstack/react-start";
import { z, type ZodType } from "zod";

/**
 * The Bun API. In the browser it is same-origin (`/api`, `/media` are proxied by the web server); during SSR
 * the server calls it directly at API_URL.
 */
const apiBase = createIsomorphicFn()
  .server(() => (process.env.API_URL ?? "http://localhost:3001").replace(/\/$/, ""))
  .client(() => "");

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function request<T>(path: string, schema: ZodType<T>, init?: RequestInit): Promise<T> {
  const res = await fetch(`${apiBase()}${path}`, {
    ...init,
    headers: init?.body ? { "content-type": "application/json", ...init.headers } : init?.headers,
    signal: init?.signal ?? AbortSignal.timeout(10_000),
  });
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const message = (body as { error?: string } | null)?.error ?? `Request failed (${res.status})`;
    throw new ApiError(message, res.status);
  }
  return schema.parse(body);
}

export interface StudioOverview {
  health: HealthResponse | null;
  sermons: SermonSummary[];
  error: string | null;
}

export async function fetchOverview(): Promise<StudioOverview> {
  try {
    const health = await request("/api/health", HealthResponse).catch((err) => {
      // A 503 still carries the health body.
      if (err instanceof ApiError && err.status === 503) return null;
      throw err;
    });
    if (!health?.db.ok) return { health, sermons: [], error: health ? null : "Database unreachable" };
    const { sermons } = await request("/api/sermons", SermonListResponse);
    return { health, sermons, error: null };
  } catch (err) {
    return { health: null, sermons: [], error: err instanceof Error ? err.message : String(err) };
  }
}

export const overviewQuery = queryOptions({
  queryKey: ["studio", "overview"],
  queryFn: fetchOverview,
  refetchInterval: 10_000,
});

export const churchesQuery = queryOptions({
  queryKey: ["studio", "churches"],
  queryFn: () => request("/api/churches", ChurchListResponse),
});

export const sermonQuery = (id: string) =>
  queryOptions({
    queryKey: ["studio", "sermon", id],
    queryFn: () => request(`/api/sermons/${id}`, SermonDetail),
    // Poll every second while an edit, clip render or publish runs, so each step shows as it happens.
    refetchInterval: (q) => (q.state.data && isBusy(q.state.data) ? 1000 : false),
  });

const running = (j: { status: string } | null) => j != null && (j.status === "queued" || j.status === "running");

export function isBusy(s: SermonDetail): boolean {
  const p = s.publishing;
  return (
    s.status === "processing" ||
    running(p.clips.job) ||
    running(p.youtube.job) ||
    running(p.youtube.copyJob) ||
    running(p.podcast.job) ||
    p.clips.clips.some((c) => c.status === "pending" || c.status === "rendering" || running(c.youtubeJob))
  );
}

const JobResponse = z.object({ job: JobSummary });

export function makeClips(sermonId: string, editRevision: number) {
  return request(`/api/sermons/${sermonId}/clips`, JobResponse, { method: "POST", body: JSON.stringify({ editRevision }) });
}

/** Redo clips (no `clipId`) or Redo this one, from the clip round the page shows. */
export function redoClips(sermonId: string, editRevision: number, round: number, clipId?: string) {
  return request(`/api/sermons/${sermonId}/clips/redo`, JobResponse, { method: "POST", body: JSON.stringify({ editRevision, round, clipId }) });
}

export function writeYouTubeCopy(sermonId: string, editRevision: number) {
  return request(`/api/sermons/${sermonId}/youtube/copy`, JobResponse, { method: "POST", body: JSON.stringify({ editRevision }) });
}

export async function removeClip(clipId: string) {
  const res = await fetch(`/api/clips/${clipId}`, { method: "DELETE" });
  if (!res.ok) throw new ApiError(`Couldn't remove the clip (${res.status})`, res.status);
}

export function editCaptions(clipId: string, captionRevision: number, texts: string[]) {
  return request(`/api/clips/${clipId}/captions`, ClipSummary, { method: "PUT", body: JSON.stringify({ captionRevision, texts }) });
}

/** Save a new start and end: captions are rebuilt from the transcript and the clip renders again. */
export function trimClip(clipId: string, input: TrimClipInput) {
  return request(`/api/clips/${clipId}/window`, ClipSummary, { method: "PUT", body: JSON.stringify(input) });
}

/** The words of one edit revision: they never change, so they are fetched once. */
/**
 * What AI cost for one sermon and in total. `version` changes when the clip job does, so the panel refreshes
 * when Make clips finishes.
 */
export const aiUsageQuery = (sermonId: string, version: string) =>
  queryOptions({
    queryKey: ["studio", "ai-usage", sermonId, version],
    queryFn: () => request(`/api/ai-usage?sermonId=${sermonId}`, AiUsageSummary),
  });

export const transcriptQuery = (sermonId: string, revision: number) =>
  queryOptions({
    queryKey: ["studio", "transcript", sermonId, revision],
    queryFn: () => request(`/api/sermons/${sermonId}/transcript?revision=${revision}`, TranscriptResponse, { signal: AbortSignal.timeout(30_000) }),
    staleTime: Infinity,
  });

/** Loudness peaks of one edit revision's master, decoded to bytes. The first request decodes the audio (a few seconds). */
export const waveformQuery = (sermonId: string, revision: number) =>
  queryOptions({
    queryKey: ["studio", "waveform", sermonId, revision],
    queryFn: async () => {
      const r = await request(`/api/sermons/${sermonId}/waveform?revision=${revision}`, WaveformResponse, { signal: AbortSignal.timeout(120_000) });
      return { peaksPerSecond: r.peaksPerSecond, peaks: Uint8Array.from(atob(r.peaks), (c) => c.charCodeAt(0)) };
    },
    staleTime: Infinity,
  });

/** Save a clip's title and social caption. Nothing is posted; a clip whose style shows the title renders again. */
export function editClipPost(clipId: string, input: { title: string; socialCaption: string | null }) {
  return request(`/api/clips/${clipId}/post`, ClipSummary, { method: "PUT", body: JSON.stringify(input) });
}

export function publishYouTube(sermonId: string, input: PublishYouTubeRequest) {
  return request(`/api/sermons/${sermonId}/youtube`, JobResponse, { method: "POST", body: JSON.stringify(input) });
}

export function publishPodcast(sermonId: string, editRevision: number) {
  return request(`/api/sermons/${sermonId}/podcast`, z.object({ jobId: z.string() }), { method: "POST", body: JSON.stringify({ editRevision }) });
}

/** Post one render of a clip to YouTube as he chose. The title and description are saved as the clip's post text. */
export function postClipYouTube(clipId: string, input: PostClipYouTubeRequest) {
  return request(`/api/clips/${clipId}/youtube`, JobResponse, { method: "POST", body: JSON.stringify(input) });
}

const ThumbnailResponse = z.object({ thumbnail: z.object({ url: z.string(), frameSeconds: z.number().nullable() }).nullable() });

/** Use the edited sermon's frame at `atSeconds` as the YouTube thumbnail (rendered 1280×720). */
export function thumbnailFromFrame(sermonId: string, editRevision: number, atSeconds: number) {
  return request(`/api/sermons/${sermonId}/thumbnail/frame`, ThumbnailResponse, { method: "POST", body: JSON.stringify({ editRevision, atSeconds }), signal: AbortSignal.timeout(60_000) });
}

/** Upload a JPG or PNG as the YouTube thumbnail. The API checks YouTube's rules (2 MB, 16:9, 640 px wide). */
export function uploadThumbnail(sermonId: string, file: File) {
  return request(`/api/sermons/${sermonId}/thumbnail`, ThumbnailResponse, { method: "PUT", body: file, headers: { "content-type": file.type }, signal: AbortSignal.timeout(60_000) });
}

export function removeThumbnail(sermonId: string) {
  return request(`/api/sermons/${sermonId}/thumbnail`, ThumbnailResponse, { method: "DELETE" });
}

/** Send the chosen thumbnail to the posted video again (after YouTube refused it). */
export function retryThumbnail(sermonId: string) {
  return request(`/api/sermons/${sermonId}/youtube/thumbnail`, z.object({ applied: z.boolean(), error: z.string().nullable() }), { method: "POST", signal: AbortSignal.timeout(60_000) });
}

/** YouTube, the podcast feed and their states for the Connections page. */
export const connectionsQuery = (churchId: string) =>
  queryOptions({
    queryKey: ["studio", "connections", churchId],
    queryFn: () => request(`/api/churches/${churchId}/connections`, ConnectionsResponse),
  });

/** The church and a count of what Studio holds for it (for Delete church). */
export const churchQuery = (churchId: string) =>
  queryOptions({
    queryKey: ["studio", "church", churchId],
    queryFn: () => request(`/api/churches/${churchId}`, ChurchDetail),
  });

/** Delete a sermon and every file made from it. Deleting one already gone is fine. */
export async function deleteSermon(sermonId: string) {
  const res = await fetch(`/api/sermons/${sermonId}`, { method: "DELETE", signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new ApiError(`Couldn't delete the sermon (${res.status}). Try again.`, res.status);
}

/** Delete the church and everything Studio holds for it. `confirmName` is what the pastor typed. */
export function deleteChurch(churchId: string, confirmName: string) {
  return request(`/api/churches/${churchId}`, DeleteChurchResult, { method: "DELETE", body: JSON.stringify({ confirmName }), signal: AbortSignal.timeout(120_000) });
}

export async function disconnectYouTube(churchId: string) {
  const res = await fetch(`/api/churches/${churchId}/youtube`, { method: "DELETE" });
  if (!res.ok) throw new ApiError(`Couldn't disconnect YouTube (${res.status})`, res.status);
}

/** A full-page navigation to Google's consent screen; the API redirects back to `returnTo`. */
export function youtubeConnectHref(churchId: string, returnTo: string): string {
  return `/api/youtube/connect?${new URLSearchParams({ churchId, returnTo })}`;
}

export function createSermon(input: CreateSermonInput) {
  return request("/api/sermons", SermonSummary, { method: "POST", body: JSON.stringify(input) });
}

const StartEditResponse = z.object({ revision: z.number().int(), job: JobSummary.nullable() });

export function startEdit(sermonId: string, input: StartEditInput) {
  return request(`/api/sermons/${sermonId}/edit`, StartEditResponse, { method: "POST", body: JSON.stringify(input) });
}

/** Put a recording's uploaded files in order. Reading every file's ends takes a few seconds per file. */
export function orderUploads(parts: OrderPartsInput["parts"], signal?: AbortSignal) {
  return request("/api/uploads/order", PartsOrder, { method: "POST", body: JSON.stringify({ parts }), signal: signal ?? AbortSignal.timeout(10 * 60_000) });
}

/** Join the files in this order into one recording. Stitching takes seconds; re-encoding mixed formats takes minutes. */
export function joinUploads(joinId: string, uploadIds: string[], signal?: AbortSignal) {
  return request("/api/uploads/join", JoinResult, { method: "POST", body: JSON.stringify({ joinId, uploadIds }), signal: signal ?? AbortSignal.timeout(60 * 60_000) });
}

/**
 * Stream one file to `PUT /api/uploads/:id`. XHR rather than fetch: it is the only browser API that reports
 * upload progress. The file streams from disk; the page never holds it in memory.
 */
export function uploadFile(
  uploadId: string,
  file: File,
  onProgress: (sentBytes: number) => void,
  signal?: AbortSignal,
): Promise<UploadResult> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", `/api/uploads/${uploadId}?name=${encodeURIComponent(file.name)}`);
    xhr.setRequestHeader("content-type", file.type || "application/octet-stream");
    xhr.upload.onprogress = (e) => onProgress(e.loaded);
    xhr.onload = () => {
      let body: unknown = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {}
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress(file.size);
        resolve(UploadResult.parse(body));
      } else {
        reject(new ApiError((body as { error?: string } | null)?.error ?? `Upload failed (${xhr.status})`, xhr.status));
      }
    };
    xhr.onerror = () => reject(new ApiError("Upload stopped. Check your connection and try again.", 0));
    xhr.onabort = () => reject(new ApiError("Upload cancelled.", 0));
    signal?.addEventListener("abort", () => xhr.abort());
    xhr.send(file);
  });
}

/** The church's branding and caption style, and the clip Settings > Branding previews on. */
export const brandingQuery = (churchId: string) =>
  queryOptions({
    queryKey: ["studio", "branding", churchId],
    queryFn: () => request(`/api/churches/${churchId}/branding`, ChurchBranding),
  });

export function saveBranding(churchId: string, input: SaveBrandingInput) {
  return request(`/api/churches/${churchId}/branding`, ChurchBranding, { method: "PUT", body: JSON.stringify(input) });
}

/** Upload a PNG logo; Studio scales it down, keeps it with the church and turns it on. */
export function uploadLogo(churchId: string, file: File) {
  return request(`/api/churches/${churchId}/branding/logo`, ChurchBranding, { method: "PUT", body: file, headers: { "content-type": file.type }, signal: AbortSignal.timeout(60_000) });
}

export function removeLogo(churchId: string) {
  return request(`/api/churches/${churchId}/branding/logo`, ChurchBranding, { method: "DELETE" });
}

/**
 * What the style picker plays every style with, in the browser: the clip without captions, its caption lines and
 * today's branding. Keyed by the clip's caption revision, so a saved change loads fresh.
 */
export const captionPreviewQuery = (clipId: string, captionRevision: number) =>
  queryOptions({
    queryKey: ["studio", "caption-preview", clipId, captionRevision],
    queryFn: () => request(`/api/clips/${clipId}/caption-preview`, CaptionPreview, { signal: AbortSignal.timeout(30_000) }),
    staleTime: 60_000,
  });

/** Use for this clip only, or Set as church default: the clip renders again with the look. */
export function saveClipLook(clipId: string, input: SaveClipLookInput) {
  return request(`/api/clips/${clipId}/look`, ClipSummary, { method: "PUT", body: JSON.stringify(input) });
}

/** The speaker on this sermon's clips (its preacher); null uses the church's speaker name. */
export function saveSpeaker(sermonId: string, speaker: string | null) {
  return request(`/api/sermons/${sermonId}/speaker`, z.object({ speaker: z.string().nullable() }), { method: "PUT", body: JSON.stringify({ speaker }) });
}
