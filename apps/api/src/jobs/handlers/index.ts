import type { JobHandlers } from "../types.ts";
import { autoEdit } from "./auto-edit.ts";
import { makeClips } from "./make-clips.ts";
import { podcastPublish } from "./podcast-publish.ts";
import { reelRender } from "./reel-render.ts";
import { youtubeCopy } from "./youtube-copy.ts";
import { clipYouTubeUpload, youtubeUpload } from "./youtube-upload.ts";

export const handlers: JobHandlers = {
  auto_edit: autoEdit,
  make_clips: makeClips,
  podcast_publish: podcastPublish,
  reel_render: reelRender,
  youtube_upload: youtubeUpload,
  clip_youtube_upload: clipYouTubeUpload,
  youtube_copy: youtubeCopy,
};
