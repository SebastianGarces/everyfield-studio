import type { JobKindHandler } from "../types.ts";

/**
 * Slice 1 TODO: OAuth with the church's YouTube channel (sandbox/test channel only during development),
 * resumable upload of the master edit, then store `sermons.youtube_video_id`.
 * Until wired, the job fails with a named reason instead of pretending to publish.
 */
export const youtubeUpload: JobKindHandler = { run: async () => {
  throw new Error("youtube_upload is not wired yet (needs YouTube OAuth credentials and a sandbox channel)");
} };
