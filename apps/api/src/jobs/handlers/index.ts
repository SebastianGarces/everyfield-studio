import type { JobHandlers } from "../types.ts";
import { autoEdit } from "./auto-edit.ts";
import { podcastPublish } from "./podcast-publish.ts";
import { reelRender } from "./reel-render.ts";
import { youtubeUpload } from "./youtube-upload.ts";

export const handlers: JobHandlers = {
  auto_edit: autoEdit,
  podcast_publish: podcastPublish,
  reel_render: reelRender,
  youtube_upload: youtubeUpload,
};
