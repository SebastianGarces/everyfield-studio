import { z } from "zod";

/**
 * Slice 1 domain vocabulary, shared by the DB schema, the API and the web app.
 * The DB enums in @studio/db are built from these tuples so the two never drift.
 */

export const SERMON_STATUSES = [
  "uploaded", // raw file stored, nothing processed yet
  "processing", // an edit is queued or running
  "ready", // the edited sermon is rendered and playable
  "failed", // the latest edit failed; the raw upload is untouched
] as const;
export const SermonStatus = z.enum(SERMON_STATUSES);
export type SermonStatus = z.infer<typeof SermonStatus>;

export const JOB_KINDS = [
  "auto_edit", // find the sermon, trim pauses, even the volume, stitch bumpers → the edited master
  "youtube_upload", // publish the master edit to YouTube
  "podcast_publish", // extract audio, add an item to the church's podcast RSS feed
  "reel_render", // render a 9:16 vertical clip for download
  "make_clips", // transcribe the edited sermon, pick the strongest moments, queue one reel_render per clip
  "clip_youtube_upload", // post one rendered clip to YouTube
  "youtube_copy", // after each edit: transcribe it and have AI write the suggested YouTube title and description
] as const;
export const JobKind = z.enum(JOB_KINDS);
export type JobKind = z.infer<typeof JobKind>;

export const JOB_STATUSES = ["queued", "running", "succeeded", "failed", "cancelled"] as const;
export const JobStatus = z.enum(JOB_STATUSES);
export type JobStatus = z.infer<typeof JobStatus>;

export const TERMINAL_JOB_STATUSES: readonly JobStatus[] = ["succeeded", "failed", "cancelled"];

/** Legal job state transitions. Anything not listed is refused. */
const JOB_TRANSITIONS: Record<JobStatus, readonly JobStatus[]> = {
  queued: ["running", "cancelled"],
  running: ["succeeded", "failed", "queued" /* retry after failure with attempts left */, "cancelled"],
  succeeded: [],
  failed: ["queued" /* manual retry */],
  cancelled: [],
};

export function canTransitionJob(from: JobStatus, to: JobStatus): boolean {
  return JOB_TRANSITIONS[from].includes(to);
}

export const CLIP_STATUSES = ["pending", "rendering", "ready", "failed"] as const;
export const ClipStatus = z.enum(CLIP_STATUSES);
export type ClipStatus = z.infer<typeof ClipStatus>;

export const BUMPER_POSITIONS = ["opening", "closing"] as const;
export const BumperPosition = z.enum(BUMPER_POSITIONS);
export type BumperPosition = z.infer<typeof BumperPosition>;

/** Vertical reels are always 9:16. */
export const REEL_ASPECT = { width: 1080, height: 1920 } as const;

/**
 * The auto-edit pipeline, in order. A re-render after a nudge reuses the stored analysis and skips the
 * first three steps (they report "skipped").
 */
export const EDIT_STEPS = [
  { key: "extract_audio", label: "Extract audio" },
  { key: "analyze_audio", label: "Find speech, music and pauses" },
  { key: "detect_sermon", label: "Find where the sermon starts and ends" },
  { key: "trim_pauses", label: "Shorten long pauses" },
  { key: "measure_loudness", label: "Even out the volume" },
  { key: "render", label: "Render with opening and closing clips" },
] as const;
export type EditStepKey = (typeof EDIT_STEPS)[number]["key"];
export const EditStepKey = z.enum(EDIT_STEPS.map((s) => s.key) as [EditStepKey, ...EditStepKey[]]);

/** Steps of a make_clips job. Each clip then renders in its own reel_render job. */
export const CLIP_STEPS = [
  { key: "transcribe", label: "Transcribe the sermon" },
  { key: "pick_moments", label: "Pick the strongest moments" },
  { key: "write_copy", label: "Write titles and captions" },
] as const;

/** Steps of a youtube_copy job: the suggested YouTube title and description for one edit revision. */
export const YOUTUBE_COPY_STEPS = [
  { key: "transcribe", label: "Transcribe the sermon" },
  { key: "write_copy", label: "Write the title and description" },
] as const;

/** The sermon's post to YouTube: the video, then its custom thumbnail (skipped when none was chosen). */
export const YOUTUBE_STEPS = [
  { key: "upload", label: "Upload to YouTube" },
  { key: "thumbnail", label: "Set the thumbnail" },
] as const;

/** A clip's post to YouTube. No thumbnail step: the API can't set a custom thumbnail on a Short. */
export const CLIP_YOUTUBE_STEPS = [{ key: "upload", label: "Upload to YouTube" }] as const;

/**
 * YouTube's custom-thumbnail rules (thumbnails.set): JPG or PNG, at most 2 MB, 16:9, at least 640 px wide. Studio
 * renders a picked frame at 1280×720, YouTube's recommended size.
 */
export const THUMBNAIL_RULES = { maxBytes: 2 * 1024 * 1024, minWidth: 640, width: 1280, height: 720, ratio: 16 / 9, ratioTolerance: 0.02 } as const;

/** One podcast episode. */
export const PODCAST_STEPS = [{ key: "extract_mp3", label: "Make the episode audio" }] as const;

/** The steps each job kind reports, in order. */
export const JOB_STEPS: Record<JobKind, readonly { key: string; label: string }[]> = {
  auto_edit: EDIT_STEPS,
  make_clips: CLIP_STEPS,
  youtube_upload: YOUTUBE_STEPS,
  podcast_publish: PODCAST_STEPS,
  reel_render: [{ key: "render", label: "Render the clip" }],
  clip_youtube_upload: CLIP_YOUTUBE_STEPS,
  youtube_copy: YOUTUBE_COPY_STEPS,
};

/**
 * Who can see a video posted to YouTube (`status.privacyStatus`). Studio defaults to `private`: the pastor makes a
 * post Unlisted or Public on purpose. A scheduled post (Publish on) goes up `private` and YouTube makes it public
 * at that time.
 */
export const YOUTUBE_VISIBILITIES = ["private", "unlisted", "public"] as const;
export const YouTubeVisibility = z.enum(YOUTUBE_VISIBILITIES);
export type YouTubeVisibility = z.infer<typeof YouTubeVisibility>;

/**
 * Why the church isn't connected to YouTube. Kept on the church until a connect succeeds or the pastor
 * disconnects, so Connections and the inline prompts can say what happened and offer Try again.
 * `cancelled`: he backed out of Google's sign-in (Google answers `access_denied`). `failed`: anything else (Google
 * refused the code, the network dropped). `revoked`: Google stopped accepting a connection that worked (access
 * removed in the Google account, or 7 days old in Testing mode); Studio deleted it. An account with no YouTube channel connects fine: connecting doesn't read
 * the channel, so that shows on the first post instead.
 */
/**
 * Why a post failed when the connected Google account has no YouTube channel (Claire's words, exact). The worker
 * fails the job with it and the pages recognize it to point at Connections instead of offering Try again.
 */
export const YOUTUBE_NO_CHANNEL_MESSAGE = "This Google account doesn't have a YouTube channel. Disconnect and connect the church's channel account.";

export const YOUTUBE_CONNECT_PROBLEMS = ["cancelled", "failed", "revoked"] as const;
export const YouTubeConnectProblem = z.enum(YOUTUBE_CONNECT_PROBLEMS);
export type YouTubeConnectProblem = z.infer<typeof YouTubeConnectProblem>;

/**
 * How a clip is framed: `crop` is a steady 9:16 window on the pastor; `fit` is the whole frame over a blurred
 * fill, used when the motion is wider than any 9:16 window (the pastor walks the stage).
 */
export const CLIP_FRAMINGS = ["crop", "fit"] as const;
export type ClipFraming = (typeof CLIP_FRAMINGS)[number];

/**
 * Clip rules (spec criterion 7). The hard cap is the platforms' own: YouTube counts a square or vertical video of
 * up to 3 minutes as a Short (uploads after Oct 15, 2024, API uploads included), and Instagram recommends Reels
 * of up to 3 minutes to people who don't follow the church. Within that, a clip is as long as its idea:
 * `typicalMinSeconds`–`typicalMaxSeconds` is a soft target for ranking, never a reason to cut a thought short.
 */
export const CLIP_RULES = {
  minSeconds: 30,
  maxSeconds: 180,
  typicalMinSeconds: 30,
  typicalMaxSeconds: 90,
  minCount: 3,
  maxCount: 5,
} as const;

/** "45 s", "1:12", "3:00": a clip length as the pastor reads it. */
export function formatClipLength(seconds: number): string {
  const s = Math.round(seconds);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export const STEP_STATUSES = ["pending", "running", "done", "skipped", "failed"] as const;
export const StepStatus = z.enum(STEP_STATUSES);
export type StepStatus = z.infer<typeof StepStatus>;

/** Editing rules, shared so the UI can explain them. */
export const EDIT_RULES = {
  /** Pauses at least this long are shortened (spec: "longer than about 1.5 seconds"). */
  minPauseSeconds: 1.5,
  /** Silence kept on each side of a shortened pause, so it lands on a natural beat (0.7 s total). */
  pausePaddingSeconds: 0.35,
  /**
   * Speech between two shortened pauses is never shorter than this: two jump cuts a second apart look like a
   * glitch, so the shorter of the two pauses is left as it was.
   */
  minKeepSeconds: 2,
  /**
   * A sound this short between two pauses with no word in it (a sip of water, a cough, a page) is not speech:
   * the pauses either side are one pause.
   */
  maxNoiseSeconds: 1,
  /** Integrated loudness target (podcast/YouTube friendly). */
  loudnessLufs: -16,
} as const;

/** How sure Studio is of a file's place when it puts a recording's files in order. */
export const ORDER_CONFIDENCES = ["high", "medium", "low"] as const;
export const OrderConfidence = z.enum(ORDER_CONFIDENCES);
export type OrderConfidence = z.infer<typeof OrderConfidence>;

/** A recording split across files: how many files one upload may join. */
export const RECORDING_PARTS = { max: 40 } as const;

/** What a language-model call was for. Every call is recorded in `ai_usage` under one of these. */
export const AI_FEATURES = ["clip_judge", "publishing_copy", "youtube_copy", "sermon_start", "pause_review", "short_title", "benediction"] as const;
export const AiFeature = z.enum(AI_FEATURES);
export type AiFeature = z.infer<typeof AiFeature>;

/**
 * The caption styles a clip can wear (caption styles and branding spec). The drawing and per-style facts live in
 * `@studio/captions`; the ids live here so the database enum is built from them.
 */
export const CAPTION_STYLE_IDS = ["CaptionsOnly", "KaraokeBanner", "Bold", "Pop", "Clean", "OnAir", "Glow"] as const;
export const CaptionStyleId = z.enum(CAPTION_STYLE_IDS);
export type CaptionStyleId = z.infer<typeof CaptionStyleId>;

/**
 * Styles a pastor may pick for one clip but never as the church default, because they take much longer to make. Pop
 * draws a new picture almost every frame and renders in about 2.3x today's time (owner and PM decision, Dec 9, 2026:
 * opt-in only, never the default).
 */
export const CLIP_ONLY_STYLES: readonly CaptionStyleId[] = ["Pop"];
export const isClipOnlyStyle = (id: CaptionStyleId) => CLIP_ONLY_STYLES.includes(id);

/**
 * Where a clip's captions and top title sit across the frame. `center`: on the frame's centre line (the default).
 * `clearButtons`: in the room left of the Reels/Shorts button column on the right, so a long line never runs under
 * it; text centres in that room, which sits left of the frame's centre (owner call, Dec 9, 2026).
 */
export const CAPTION_PLACEMENTS = ["center", "clearButtons"] as const;
export const CaptionPlacement = z.enum(CAPTION_PLACEMENTS);
export type CaptionPlacement = z.infer<typeof CaptionPlacement>;
export const DEFAULT_CAPTION_PLACEMENT: CaptionPlacement = "center";

/**
 * Where the church's logo sits on a clip, and how big (Settings > Branding; owner ask, Dec 9, 2026). The geometry and
 * the collision rules live in @studio/captions `logoLayout`. Defaults: top left, small (the look clips had before).
 */
export const LOGO_POSITIONS = ["topLeft", "topCenter", "topRight", "bottomLeft", "bottomRight"] as const;
export const LogoPosition = z.enum(LOGO_POSITIONS);
export type LogoPosition = z.infer<typeof LogoPosition>;
export const DEFAULT_LOGO_POSITION: LogoPosition = "topLeft";

/**
 * The spoken word's highlight colour (Settings > Branding): a brand colour by its role (`main`, the default;
 * `second`; `third`), read from the church's colours when drawn so editing that colour moves the highlight with it, or
 * a custom hex. Made readable when drawn (@studio/captions `fixSpokenText`, which keeps its hue). The database checks
 * the same shape (`*_highlight_color_check`).
 */
export const HIGHLIGHT_MAIN = "main";
export const HIGHLIGHT_ROLES = ["main", "second", "third"] as const;
export type HighlightRole = (typeof HIGHLIGHT_ROLES)[number];
export const HighlightColor = z.union([z.enum(HIGHLIGHT_ROLES), z.string().trim().regex(/^#[0-9a-f]{6}$/i, "Use a hex color like #1d4ed8.").transform((c) => c.toLowerCase())]);

/** The hex a highlight draws from `colors` (the church's brand colours), or undefined for the main colour / style default. */
export function highlightHex(pick: string | null | undefined, colors: readonly string[]): string | undefined {
  if (!pick || pick === "main") return undefined;
  if (pick === "second") return colors[1];
  if (pick === "third") return colors[2];
  return /^#[0-9a-f]{6}$/i.test(pick) ? pick.toLowerCase() : undefined;
}
export type HighlightColor = z.infer<typeof HighlightColor>;

export const LOGO_SIZES = ["small", "medium", "large"] as const;
export const LogoSize = z.enum(LOGO_SIZES);
export type LogoSize = z.infer<typeof LogoSize>;
export const DEFAULT_LOGO_SIZE: LogoSize = "small";

/** The fonts Studio bundles for captions; a church may pick one (Branding). Unpicked: each style keeps its own. */
export const BRAND_FONT_IDS = ["Montserrat", "Poppins", "Inter", "Anton", "Playfair"] as const;
export const BrandFontId = z.enum(BRAND_FONT_IDS);
export type BrandFontId = z.infer<typeof BrandFontId>;

/** How a clip shows its scripture reference: not at all, a small pill lower left, or a card under the title. */
export const SCRIPTURE_DISPLAYS = ["off", "tag", "card"] as const;
export const ScriptureDisplay = z.enum(SCRIPTURE_DISPLAYS);
export type ScriptureDisplay = z.infer<typeof ScriptureDisplay>;

/** Church branding limits (Settings > Branding). */
export const BRANDING_RULES = {
  /** Brand colours: main, second (accents), third (saved for later pieces). */
  maxColors: 3,
  /** The uploaded logo: a PNG, at most this big. Studio stores a copy scaled to fit `logoMaxPx`. */
  logoMaxBytes: 5 * 1024 * 1024,
  /** The uploaded PNG's own size, checked from its header before ffmpeg decodes it: a small file can hold a huge image. */
  logoMaxSourceSide: 4000,
  logoMaxSourcePixels: 16_000_000,
  logoMaxPx: 600,
  /** Speaker name on the On air lower third. */
  speakerMaxLength: 60,
  /** Scripture reference and the verse text on the card. */
  scriptureReferenceMaxLength: 40,
  scriptureTextMaxLength: 200,
} as const;
