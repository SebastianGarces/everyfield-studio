import { z } from "zod";
import { AiFeature, BRANDING_RULES, BrandFontId, CaptionPlacement, CaptionStyleId, CLIP_FRAMINGS, ClipStatus, HighlightColor, JobKind, JobStatus, LogoPosition, LogoSize, OrderConfidence, RECORDING_PARTS, ScriptureDisplay, SermonStatus, StepStatus, YouTubeConnectProblem, YouTubeVisibility } from "./domain.ts";

/** Wire contracts for the Bun API. Dates travel as ISO strings. */

export const HealthResponse = z.object({
  status: z.enum(["ok", "degraded"]),
  db: z.object({
    ok: z.boolean(),
    latencyMs: z.number().nullable(),
    error: z.string().optional(),
  }),
  version: z.string(),
  time: z.string(),
});
export type HealthResponse = z.infer<typeof HealthResponse>;

export const ChurchSummary = z.object({ id: z.string().uuid(), name: z.string(), slug: z.string() });
export type ChurchSummary = z.infer<typeof ChurchSummary>;
export const ChurchListResponse = z.object({ churches: z.array(ChurchSummary) });
export type ChurchListResponse = z.infer<typeof ChurchListResponse>;

/** `GET /api/churches/:id`: the church and what Studio holds for it, so Delete church can say exactly what goes. */
export const ChurchDetail = ChurchSummary.extend({
  holds: z.object({
    sermons: z.number().int(),
    clips: z.number().int(),
    /** Sermons in the podcast feed. */
    podcastEpisodes: z.number().int(),
    /** Sermons and clips posted to YouTube. They stay on YouTube when Studio's copy is deleted. */
    youtubeVideos: z.number().int(),
    /** The connected channel's name, or null. */
    youtubeChannel: z.string().nullable(),
  }),
});
export type ChurchDetail = z.infer<typeof ChurchDetail>;

/** `DELETE /api/churches/:id`: the pastor types the church's name to confirm. */
export const DeleteChurchInput = z.object({ confirmName: z.string() });
export type DeleteChurchInput = z.infer<typeof DeleteChurchInput>;

/**
 * What happened to the YouTube connection: Google took back Studio's access (`revoked`), there was none
 * (`not_connected`), or Google couldn't be reached (`unreachable`: the local tokens are deleted anyway, and the page
 * says how to remove Studio in the Google account).
 */
export const DeleteChurchResult = z.object({ youtube: z.enum(["revoked", "not_connected", "unreachable"]) });
export type DeleteChurchResult = z.infer<typeof DeleteChurchResult>;

export const SermonSummary = z.object({
  id: z.string().uuid(),
  churchId: z.string().uuid(),
  title: z.string(),
  preacher: z.string().nullable(),
  preachedOn: z.string().nullable(), // YYYY-MM-DD
  status: SermonStatus,
  /** Length of the raw upload, from ffprobe. */
  rawDurationSeconds: z.number().nullable(),
  /** Length of the edited sermon, once rendered. */
  durationSeconds: z.number().nullable(),
  hasOpeningClip: z.boolean(),
  hasClosingClip: z.boolean(),
  createdAt: z.string(),
});
export type SermonSummary = z.infer<typeof SermonSummary>;

export const SermonListResponse = z.object({ sermons: z.array(SermonSummary) });
export type SermonListResponse = z.infer<typeof SermonListResponse>;

/** One streamed file upload (`PUT /api/uploads/:uploadId`), probed with ffprobe. */
export const UploadResult = z.object({
  uploadId: z.string().uuid(),
  bytes: z.number().int().positive(),
  durationSeconds: z.number(),
  hasAudio: z.boolean(),
  video: z.object({ width: z.number(), height: z.number() }).nullable(),
});
export type UploadResult = z.infer<typeof UploadResult>;

/**
 * `POST /api/uploads/order`: put a recording's files (already uploaded) in order. `lastModifiedMs` is the
 * file's date as the browser saw it (the server never sees the original file).
 */
export const OrderPartsInput = z.object({
  parts: z
    .array(z.object({ uploadId: z.string().uuid(), name: z.string().max(255), lastModifiedMs: z.number().nonnegative().optional() }))
    .min(2)
    .max(RECORDING_PARTS.max),
});
export type OrderPartsInput = z.infer<typeof OrderPartsInput>;

export const OrderedPart = z.object({
  uploadId: z.string().uuid(),
  name: z.string(),
  durationSeconds: z.number(),
  confidence: OrderConfidence,
  /** Why it sits here, in words a pastor can check ("Its first frame continues from the end of C0003.MP4."). */
  reason: z.string(),
  /** Seconds at its start that repeat the previous file; the join trims them. */
  overlapSeconds: z.number(),
  /** Seconds missing before it by the camera clock (negative: overlap), when the camera recorded the time. */
  gapSeconds: z.number().nullable(),
});
export type OrderedPart = z.infer<typeof OrderedPart>;

export const PartsOrder = z.object({ parts: z.array(OrderedPart), confidence: OrderConfidence, summary: z.string() });
export type PartsOrder = z.infer<typeof PartsOrder>;

/**
 * `POST /api/uploads/join`: join the files, in this order, into one recording stored as upload `joinId`
 * (then used as `rawUploadId`). Idempotent per `joinId`.
 */
export const JoinPartsInput = z.object({
  joinId: z.string().uuid(),
  uploadIds: z.array(z.string().uuid()).min(2).max(RECORDING_PARTS.max),
});
export type JoinPartsInput = z.infer<typeof JoinPartsInput>;

/** The joined recording: an upload like any other, plus how it was joined. */
export const JoinResult = UploadResult.extend({
  /** `copy`: the files were stitched without re-encoding; `reencode`: their formats differed. */
  method: z.enum(["copy", "reencode"]),
  trimmedSeconds: z.number(),
});
export type JoinResult = z.infer<typeof JoinResult>;

/** Create a sermon from finished uploads. Idempotent per `rawUploadId`. */
export const CreateSermonInput = z.object({
  churchId: z.string().uuid(),
  title: z.string().trim().min(1).max(200),
  preacher: z.string().trim().max(120).optional(),
  preachedOn: z.iso.date().optional(),
  rawUploadId: z.string().uuid(),
  openingUploadId: z.string().uuid().optional(),
  closingUploadId: z.string().uuid().optional(),
});
export type CreateSermonInput = z.infer<typeof CreateSermonInput>;

/**
 * Start an edit. Without times it runs the whole pipeline (fresh analysis). With times it re-runs only the
 * trim and stitch with the sermon moved to [startSeconds, endSeconds] of the raw recording.
 * `baseRevision` is the edit revision the user saw: a double click or a stale tab gets the existing job back.
 */
export const StartEditInput = z
  .object({
    baseRevision: z.number().int().nonnegative(),
    startSeconds: z.number().nonnegative().optional(),
    endSeconds: z.number().positive().optional(),
  })
  .refine((v) => (v.startSeconds === undefined) === (v.endSeconds === undefined), { message: "send both startSeconds and endSeconds, or neither" })
  .refine((v) => v.startSeconds === undefined || v.endSeconds! - v.startSeconds >= 5, { message: "the sermon must be at least 5 seconds long" });
export type StartEditInput = z.infer<typeof StartEditInput>;

/** `key` is one of the job kind's steps in `JOB_STEPS`. */
export const JobStep = z.object({ key: z.string(), status: StepStatus, detail: z.string().nullable() });
export type JobStep = z.infer<typeof JobStep>;

export const JobSummary = z.object({
  id: z.string().uuid(),
  sermonId: z.string().uuid(),
  kind: JobKind,
  status: JobStatus,
  attempts: z.number().int(),
  maxAttempts: z.number().int(),
  lastError: z.string().nullable(),
  steps: z.array(JobStep),
  createdAt: z.string(),
  finishedAt: z.string().nullable(),
});
export type JobSummary = z.infer<typeof JobSummary>;

export const TIMELINE_KINDS = ["speech", "music", "silence"] as const;
/** A stretch of the raw recording, for the timeline under the nudge controls. */
export const TimelineRegion = z.object({ kind: z.enum(TIMELINE_KINDS), startSeconds: z.number(), endSeconds: z.number() });
export type TimelineRegion = z.infer<typeof TimelineRegion>;

export const BOUNDARY_METHODS = ["audio", "audio+transcript", "whole-recording", "manual"] as const;
export const BoundaryMethod = z.enum(BOUNDARY_METHODS);
export type BoundaryMethod = z.infer<typeof BoundaryMethod>;

/** What the last finished edit did, in numbers a person can check. */
export const EditReport = z.object({
  revision: z.number().int(),
  rawDurationSeconds: z.number(),
  sermonStartSeconds: z.number(),
  sermonEndSeconds: z.number(),
  boundaryMethod: BoundaryMethod,
  transcriber: z.string().nullable(),
  pausesShortened: z.number().int(),
  pauseSecondsRemoved: z.number(),
  inputLoudnessLufs: z.number().nullable(),
  targetLoudnessLufs: z.number(),
  openingClipSeconds: z.number().nullable(),
  closingClipSeconds: z.number().nullable(),
  outputDurationSeconds: z.number(),
  /** The benediction kept after the sermon (raw-recording seconds), with what was left out between them. Absent on older edits. */
  closingStartSeconds: z.number().nullable().optional(),
  closingEndSeconds: z.number().nullable().optional(),
  /** How long the benediction runs in the edit (after its pauses are shortened): where the sermon ends in the edit. */
  closingKeptSeconds: z.number().nullable().optional(),
});
export type EditReport = z.infer<typeof EditReport>;

/**
 * The benediction kept as the edit's last segment, in seconds of the raw recording: the pastor's closing blessing,
 * after whatever followed the sermon (communion, a song), which the edit leaves out. "ai": a language model found
 * it; "rules": a blessing formula in the transcript did.
 */
export const Closing = z.object({
  startSeconds: z.number(),
  endSeconds: z.number(),
  /** Its words, for the job step and the report. */
  line: z.string(),
  by: z.enum(["ai", "rules"]),
});
export type Closing = z.infer<typeof Closing>;

/** A place the edit could start: the start of a transcript sentence, what that moment is, and the sentence. */
export const StartChoice = z.object({
  startSeconds: z.number(),
  /** Short, for a button row ("Sermon begins", "Interview with Mason and Chloe"). */
  label: z.string(),
  /** The transcript sentence the edit would open on; null without a transcript. */
  line: z.string().nullable(),
});
export type StartChoice = z.infer<typeof StartChoice>;

/**
 * Where the sermon starts, as found by the last full edit: the chosen start and two or three other likely ones.
 * `confidence: "low"` means Studio saw no clear handoff to the message (or no AI answered), so the preview asks
 * the pastor to check the start.
 */
export const StartPick = z.object({
  confidence: z.enum(["high", "low"]),
  /** "ai": a language model read the transcript; "rules": it didn't (AI off or failed). */
  by: z.enum(["ai", "rules"]),
  /** One plain sentence for the preview: why it starts there, or why Studio isn't sure. */
  reason: z.string().nullable(),
  chosen: StartChoice,
  alternates: z.array(StartChoice),
});
export type StartPick = z.infer<typeof StartPick>;

export const SermonClipInfo = z.object({ durationSeconds: z.number().nullable(), url: z.string() });
export type SermonClipInfo = z.infer<typeof SermonClipInfo>;

export const SermonDetail = SermonSummary.extend({
  editRevision: z.number().int(),
  rawUrl: z.string().nullable(),
  masterUrl: z.string().nullable(),
  opening: SermonClipInfo.nullable(),
  closing: SermonClipInfo.nullable(),
  /** Where the sermon sits in the raw recording: what the next render will use. */
  sermonStartSeconds: z.number().nullable(),
  sermonEndSeconds: z.number().nullable(),
  /** What detection found, before any nudge. */
  detectedStartSeconds: z.number().nullable(),
  detectedEndSeconds: z.number().nullable(),
  boundaryMethod: BoundaryMethod.nullable(),
  /** Where the sermon starts and the other likely starts, from the last full edit; null before one or without a transcript. */
  startPick: StartPick.nullable(),
  timeline: z.array(TimelineRegion),
  report: EditReport.nullable(),
  /** The job for the current edit revision, if one was started. */
  editJob: JobSummary.nullable(),
  /** Clips, YouTube and podcast state. Nothing in here happens without an explicit click. */
  publishing: z.lazy(() => SermonPublishing),
});
export type SermonDetail = z.infer<typeof SermonDetail>;

/** One caption on screen, in seconds from the start of the clip. */
/**
 * One on-screen caption line. `words`: when each word of `text` is spoken (seconds of the clip, one per word), so
 * the render reveals each word as it is said instead of showing the whole line at its first word. Lines made
 * before word timings were kept, or whose text was edited to a different word count, show whole.
 */
export const CaptionLine = z.object({ startSeconds: z.number(), endSeconds: z.number(), text: z.string(), words: z.array(z.number()).optional() });
export type CaptionLine = z.infer<typeof CaptionLine>;

/**
 * A video Studio posted. `visibility` is what it was posted as; `publishAt` (ISO) is when YouTube makes a scheduled
 * post public (it is Private until then), or null.
 */
export const PostedVideo = z.object({
  id: z.string(),
  url: z.string(),
  title: z.string(),
  visibility: YouTubeVisibility,
  publishAt: z.string().nullable(),
  /** The channel it went to, with its page; null for posts made before Studio kept it. */
  channel: z.object({ title: z.string(), url: z.string() }).nullable(),
});
export type PostedVideo = z.infer<typeof PostedVideo>;

/** A clip's scripture extra: how it shows, the reference (AI-suggested, pastor-edited) and the verse for the card. */
export const ClipScripture = z.object({ display: ScriptureDisplay, reference: z.string().nullable(), text: z.string().nullable() });
export type ClipScripture = z.infer<typeof ClipScripture>;

/** How a clip's captions look (caption styles and branding spec). Branding is the church's, not stored per clip. */
export const ClipLook = z.object({
  /** The clip's style. Null on clips made before styles: they follow the church's style. */
  style: CaptionStyleId.nullable(),
  /** Top title on or off; null keeps the style's default. */
  showTitle: z.boolean().nullable(),
  /**
   * Captions and title centred, or clear of the app buttons. Make clips copies the church's here. Null only on clips
   * made before placement existed: they follow the church's (else centred) until their look is saved.
   */
  placement: CaptionPlacement.nullable(),
  /**
   * The logo's position and size (Branding's, copied at Make clips). Null only on clips made before these existed:
   * they follow the church's until their look is saved, which copies the church's onto them.
   */
  logo: z.object({ position: LogoPosition.nullable(), size: LogoSize.nullable() }),
  /** The spoken word's highlight ("main" or a hex), copied at Make clips. Null: made before it existed, follows the church's. */
  highlight: z.string().nullable(),
  scripture: ClipScripture,
  /** The shorter overlay title, used only when the title can't fit on 2 lines. Null when there is none yet. */
  shortTitle: z.string().nullable(),
});
export type ClipLook = z.infer<typeof ClipLook>;

export const ClipSummary = z.object({
  id: z.string().uuid(),
  sermonId: z.string().uuid(),
  title: z.string(),
  /** Where the clip sits in the edited sermon it was cut from. */
  startSeconds: z.number(),
  endSeconds: z.number(),
  editRevision: z.number().int(),
  status: ClipStatus,
  /** Why it was picked, in words a pastor can check ("Opens with a question, ends on a full sentence"). */
  reason: z.string().nullable(),
  captions: z.array(CaptionLine),
  /** Ready-to-paste post text with hashtags, written by AI (null when it wasn't). The pastor edits it. */
  socialCaption: z.string().nullable(),
  /** Bumped by each caption edit; the clip re-renders for the new revision. */
  captionRevision: z.number().int(),
  url: z.string().nullable(),
  lastError: z.string().nullable(),
  /** The 9:16 framing kept for every render of this clip: a crop at `cropX` source pixels, or `fit`. Null until the first render finds it. */
  framing: z.enum(CLIP_FRAMINGS).nullable(),
  cropX: z.number().nullable(),
  /** The clip on YouTube, once Post to YouTube finished. */
  youtube: PostedVideo.nullable(),
  /** The latest Post to YouTube job for this clip, if one was started. */
  youtubeJob: JobSummary.nullable(),
  /**
   * A YouTube upload session was started and hasn't finished (it may still complete on YouTube, and a retry resumes it).
   * Redo clips keeps such a clip, even when its upload job failed.
   */
  youtubeUploading: z.boolean(),
  /** The pastor changed it by hand (caption words, trim, title or post text): Redo clips keeps it. */
  handEdited: z.boolean(),
  /** The sermon's clip round it was made in; below `ClipsState.round` means a redo kept it. */
  round: z.number().int(),
  look: ClipLook,
});
export type ClipSummary = z.infer<typeof ClipSummary>;

/**
 * `PUT /api/clips/:id/look`: the Caption style picker's Save. `scope` "clip" is Use for this clip only; "church" is
 * Set as church default, which also gives this clip the look (clips already made keep theirs). Either way the clip
 * renders again when its look changed. Guarded by `captionRevision` like a caption edit.
 */
/** A sermon's speaker name for On air; empty or blank means "use the church's". */
const SpeakerName = z
  .string()
  .trim()
  .max(BRANDING_RULES.speakerMaxLength)
  .nullable()
  .transform((v) => v || null);

export const SaveClipLookInput = z.object({
  captionRevision: z.number().int().nonnegative(),
  scope: z.enum(["clip", "church"]),
  style: CaptionStyleId,
  showTitle: z.boolean().nullable(),
  /** Left out (a page loaded before placement existed): the clip keeps its own. */
  placement: CaptionPlacement.optional(),
  scripture: z.object({
    display: ScriptureDisplay,
    reference: z.string().trim().max(BRANDING_RULES.scriptureReferenceMaxLength).nullable(),
    text: z.string().trim().max(BRANDING_RULES.scriptureTextMaxLength).nullable(),
  }),
  /**
   * The sermon's speaker override, saved in the same transaction as the look, so a 409 on the look leaves it
   * unchanged. Left out: the speaker isn't touched.
   */
  sermonSpeaker: SpeakerName.optional(),
});
export type SaveClipLookInput = z.infer<typeof SaveClipLookInput>;

const HEX = /^#[0-9a-f]{6}$/i;

/** `GET /api/churches/:id/branding`: the church's branding, its caption style, and a clip to preview them on. */
export const ChurchBranding = z.object({
  churchId: z.string().uuid(),
  churchName: z.string(),
  /** 0 to 3 hex colours: main, second, third. */
  colors: z.array(z.string().regex(HEX)),
  font: BrandFontId.nullable(),
  /** The stored logo (a PNG), or null. */
  logoUrl: z.string().nullable(),
  logoOn: z.boolean(),
  /** On the On air lower third unless the sermon names its own speaker. */
  speakerName: z.string().nullable(),
  /** The church's caption style (null: none picked, so Captions only) and its top-title setting. */
  captionStyle: CaptionStyleId.nullable(),
  captionShowTitle: z.boolean().nullable(),
  /** Where new clips put captions and title; Make clips copies it onto each (null: none picked, so centred). */
  captionPlacement: CaptionPlacement.nullable(),
  /** Where the logo sits and how big on new clips; Make clips copies both onto each (null: top left, small). */
  logoPosition: LogoPosition.nullable(),
  logoSize: LogoSize.nullable(),
  /** The spoken word's highlight on new clips: "main" (the main brand colour) or a hex. Null: "main". */
  highlightColor: z.string().nullable(),
  /** The church's latest finished clip, to preview styles on; null before any clip is made. */
  previewClipId: z.string().uuid().nullable(),
});
export type ChurchBranding = z.infer<typeof ChurchBranding>;

/**
 * `PUT /api/churches/:id/branding/logo`: a logo uploaded but not yet saved. It shows in the Branding preview only;
 * clips use it once Save sends `logo: { upload }`.
 */
export const LogoUpload = z.object({
  upload: z.string().uuid(),
  /** The staged PNG, for the preview. */
  logoUrl: z.string(),
});
export type LogoUpload = z.infer<typeof LogoUpload>;

/**
 * `PUT /api/churches/:id/branding`: Settings > Branding's Save. `logo` keeps the saved logo, removes it, or puts a
 * staged upload in its place.
 */
export const SaveBrandingInput = z.object({
  colors: z
    .array(z.string().trim().regex(HEX, "Use a hex color like #1d4ed8."))
    .max(BRANDING_RULES.maxColors)
    .transform((c) => c.map((x) => x.toLowerCase())),
  font: BrandFontId.nullable(),
  logo: z.union([z.literal("keep"), z.literal("remove"), z.object({ upload: z.string().uuid() })]).default("keep"),
  logoOn: z.boolean(),
  /** The church's caption placement, copied onto clips made from now on (clips already made keep theirs). Left out: unchanged. */
  captionPlacement: CaptionPlacement.optional(),
  /** The logo's position and size, copied onto clips made from now on, like placement. Left out: unchanged. */
  logoPosition: LogoPosition.optional(),
  logoSize: LogoSize.optional(),
  /** The highlight colour, copied onto clips made from now on. Left out: unchanged. */
  highlightColor: HighlightColor.optional(),
  speakerName: z
    .string()
    .trim()
    .max(BRANDING_RULES.speakerMaxLength)
    .nullable()
    .transform((v) => v || null),
});
export type SaveBrandingInput = z.infer<typeof SaveBrandingInput>;

/**
 * `GET /api/clips/:id/caption-preview`: everything the picker needs to play any style on this clip in the browser,
 * with no render: the clip without captions (`plainUrl`, same crop as its render), its caption lines as the render
 * draws them, and the inputs the render would use today.
 */
export const CaptionPreview = z.object({
  clipId: z.string().uuid(),
  plainUrl: z.string(),
  fps: z.number().positive(),
  durationSeconds: z.number().positive(),
  lines: z.array(CaptionLine),
  title: z.string(),
  shortTitle: z.string().nullable(),
  /** The sermon's own speaker override, and the church's; the lower third uses the first that is set. */
  sermonSpeaker: z.string().nullable(),
  churchSpeaker: z.string().nullable(),
  branding: ChurchBranding,
  look: ClipLook,
});
export type CaptionPreview = z.infer<typeof CaptionPreview>;

/** `POST /api/sermons/:id/clips`: pick and render clips from the edit the user is looking at. */
export const MakeClipsInput = z.object({ editRevision: z.number().int().positive() });
export type MakeClipsInput = z.infer<typeof MakeClipsInput>;

/**
 * `POST /api/sermons/:id/clips/redo`: the confirmed Redo clips (no `clipId`) or Redo this one (`clipId`). `round` is
 * the clip round the page showed: a stale tab or a double click joins the redo already started.
 */
export const RedoClipsInput = z.object({ editRevision: z.number().int().positive(), round: z.number().int().nonnegative(), clipId: z.string().uuid().optional() });
export type RedoClipsInput = z.infer<typeof RedoClipsInput>;

/** `POST /api/sermons/:id/youtube/copy`: the Write with AI click; (re)writes the suggested title and description. */
export const WriteYouTubeCopyInput = z.object({ editRevision: z.number().int().positive() });
export type WriteYouTubeCopyInput = z.infer<typeof WriteYouTubeCopyInput>;

/** `PUT /api/clips/:id/captions`: new text for each caption (timings stay). */
export const EditCaptionsInput = z.object({
  captionRevision: z.number().int().nonnegative(),
  texts: z.array(z.string().trim().max(80)).min(1),
});
export type EditCaptionsInput = z.infer<typeof EditCaptionsInput>;

/**
 * `PUT /api/clips/:id/window`: a new start and end in the edited sermon. Captions are rebuilt from the transcript
 * and the clip renders again. Guarded by `captionRevision` like a caption edit.
 */
export const TrimClipInput = z.object({
  captionRevision: z.number().int().nonnegative(),
  startSeconds: z.number().nonnegative(),
  endSeconds: z.number().positive(),
});
export type TrimClipInput = z.infer<typeof TrimClipInput>;

export const TranscriptWord = z.object({ startSeconds: z.number(), endSeconds: z.number(), text: z.string() });

/** `GET /api/sermons/:id/transcript?revision=N`: the word timings Make clips found for that edit. */
export const TranscriptResponse = z.object({ revision: z.number().int(), transcriber: z.string(), words: z.array(TranscriptWord) });
export type TranscriptResponse = z.infer<typeof TranscriptResponse>;

/**
 * `GET /api/sermons/:id/waveform?revision=N`: loudness peaks of the edited master for the trim timeline,
 * `peaksPerSecond` values from 0 to 255, base64 encoded.
 */
export const WaveformResponse = z.object({ revision: z.number().int(), peaksPerSecond: z.number().int().positive(), peaks: z.string() });
export type WaveformResponse = z.infer<typeof WaveformResponse>;
/** `PUT /api/clips/:id/post`: the clip's title and social caption, as the pastor edited them. */
export const EditClipPostInput = z.object({
  title: z.string().trim().min(1).max(100),
  socialCaption: z.string().trim().max(2200).nullable(),
});
export type EditClipPostInput = z.infer<typeof EditClipPostInput>;

/** AI-written YouTube copy for one edit revision. Only prefills the form: it is never published on its own. */
export const YouTubeSuggestion = z.object({ editRevision: z.number().int(), title: z.string(), description: z.string(), by: z.string() });
export type YouTubeSuggestion = z.infer<typeof YouTubeSuggestion>;

export const ClipsState = z.object({
  /** The local speech-to-text this machine runs, or null: clips need it for captions. */
  transcriber: z.string().nullable(),
  /** The latest Make clips job for the current edit: the first one, or the latest redo. */
  job: JobSummary.nullable(),
  clips: z.array(ClipSummary),
  /** The sermon's clip round: how many redos have landed. */
  round: z.number().int(),
  /** When `job` is a redo: which one (`clipId` for Redo this one), so Try again asks for the same thing. */
  redo: z.object({ clipId: z.string().uuid().nullable() }).nullable(),
});
export type ClipsState = z.infer<typeof ClipsState>;

/**
 * A YouTube connection as the pastor sees it: the Google account he signed in with, and the channel once the first
 * post has named it. `email` is null on connections made before Studio kept it.
 */
export const YouTubeAccount = z.object({
  email: z.string().nullable(),
  /** The channel the first post went to, with its page on YouTube. */
  channel: z.object({ id: z.string(), title: z.string(), url: z.string() }).nullable(),
  /**
   * No post has named the channel yet, and no one has confirmed a public post on this connection: the first Public or
   * Unlisted post asks once ("This will post publicly to the YouTube channel of <email>. Post now?").
   */
  confirmPublicPost: z.boolean(),
});
export type YouTubeAccount = z.infer<typeof YouTubeAccount>;

export const youtubeChannelUrl = (channelId: string) => `https://www.youtube.com/channel/${encodeURIComponent(channelId)}`;

/** The one line asked before the first public post on a connection whose channel Studio can't see yet. */
export const publicPostConfirmLine = (email: string | null) =>
  `This will post publicly to the YouTube channel of ${email ?? "the connected Google account"}. Post now?`;

/**
 * Whether this post must be confirmed first: Public or Unlisted (a scheduled post goes up Private, and its channel is
 * named before it turns public) on a connection that hasn't posted or confirmed yet.
 */
export function needsPublicPostConfirm(account: Pick<YouTubeAccount, "confirmPublicPost">, post: { visibility: YouTubeVisibility; publishAt: string | null }): boolean {
  return account.confirmPublicPost && post.publishAt == null && post.visibility !== "private";
}

export const YouTubeState = z.object({
  /** Client id and secret are set in the environment. */
  configured: z.boolean(),
  /** The redirect URI to register in the Google Cloud console. */
  redirectUri: z.string().nullable(),
  /** The connected Google account, or null when YouTube isn't connected. */
  account: YouTubeAccount.nullable(),
  job: JobSummary.nullable(),
  video: PostedVideo.nullable(),
  /** AI-written title and description for the current edit, or null (the form starts from the sermon's details). */
  suggestion: YouTubeSuggestion.pick({ title: true, description: true, by: true }).nullable(),
  /** The youtube_copy job that writes `suggestion` for the current edit (queued after every edit), or null. */
  copyJob: JobSummary.nullable(),
  /** Google stopped accepting the stored connection (revoked, or 7 days old in Testing mode): connect again. */
  needsReconnect: z.boolean(),
  /** Why the last Connect YouTube attempt failed, while not connected; null otherwise. */
  problem: YouTubeConnectProblem.nullable(),
  /** The custom thumbnail chosen for the post: a frame of the edit (`frameSeconds`) or an uploaded image (null). */
  thumbnail: z.object({ url: z.string(), frameSeconds: z.number().nullable() }).nullable(),
  /** After posting with a thumbnail: whether YouTube took it, and if not, why in plain words. */
  thumbnailResult: z.object({ applied: z.boolean(), error: z.string().nullable() }).nullable(),
});
export type YouTubeState = z.infer<typeof YouTubeState>;

/** YouTube rejects `<` and `>` in a title or description (400 invalidTitle / invalidDescription): drop them. */
const withoutAngles = (s: string) => s.replace(/[<>]/g, "");
const utf8Bytes = (s: string) => new TextEncoder().encode(s).length;

export const PublishYouTubeInput = z.object({
  editRevision: z.number().int().positive(),
  title: z.string().transform(withoutAngles).pipe(z.string().trim().min(1).max(100)),
  // YouTube counts the description limit in bytes, not characters.
  description: z
    .string()
    .default("")
    .transform(withoutAngles)
    .refine((d) => utf8Bytes(d) <= 5000, "The description is too long for YouTube (5,000 bytes)."),
  /** Who can see it. Private unless the pastor picks otherwise. Ignored when `publishAt` is set (scheduled posts go up Private). */
  visibility: YouTubeVisibility.default("private"),
  /** Publish on: when YouTube makes it public (ISO with offset). Must be in the future; the API checks. */
  publishAt: z.iso.datetime({ offset: true }).nullable().default(null),
  /** The pastor answered Post to the one-time line `publicPostConfirmLine` asks (see `needsPublicPostConfirm`). */
  confirmedPublic: z.boolean().default(false),
});
export type PublishYouTubeInput = z.infer<typeof PublishYouTubeInput>;
/** What the page sends: `confirmedPublic` may be left out. */
export type PublishYouTubeRequest = z.input<typeof PublishYouTubeInput>;

/** `POST /api/sermons/:id/thumbnail/frame`: use the edited sermon's frame at `atSeconds` as the YouTube thumbnail. */
export const ThumbnailFrameInput = z.object({ editRevision: z.number().int().positive(), atSeconds: z.number().nonnegative() });
export type ThumbnailFrameInput = z.infer<typeof ThumbnailFrameInput>;

/** `POST /api/clips/:id/youtube`: post this render of the clip (its `captionRevision`) with this title and description. */
export const PostClipYouTubeInput = PublishYouTubeInput.omit({ editRevision: true }).extend({ captionRevision: z.number().int().nonnegative() });
export type PostClipYouTubeInput = z.infer<typeof PostClipYouTubeInput>;
export type PostClipYouTubeRequest = z.input<typeof PostClipYouTubeInput>;

/**
 * YouTube's state on the Connections page. `not_set_up`: Studio has no Google sign-in credentials, so there is
 * nothing to click. `problem` (only when `not_connected`): why the last attempt failed.
 */
export const YouTubeConnection = z.discriminatedUnion("status", [
  z.object({ status: z.literal("not_set_up") }),
  z.object({ status: z.literal("not_connected"), problem: YouTubeConnectProblem.nullable() }),
  z.object({ status: z.literal("connected"), ...YouTubeAccount.shape }),
]);
export type YouTubeConnection = z.infer<typeof YouTubeConnection>;

/** `GET /api/churches/:id/connections`: everything the Connections page lists. */
export const ConnectionsResponse = z.object({
  churchId: z.string().uuid(),
  youtube: YouTubeConnection,
  podcast: z.object({
    feedUrl: z.string(),
    ownerEmailMissing: z.boolean(),
    /** False while the feed is on a localhost address: Spotify and Apple can't reach it until a public URL is set. */
    reachable: z.boolean(),
  }),
});
export type ConnectionsResponse = z.infer<typeof ConnectionsResponse>;

export const PodcastState = z.object({
  feedUrl: z.string(),
  /** No itunes:owner email: Spotify can't send its ownership code until one is set. */
  ownerEmailMissing: z.boolean(),
  job: JobSummary.nullable(),
  episode: z.object({ title: z.string(), audioUrl: z.string(), publishedAt: z.string(), editRevision: z.number().int() }).nullable(),
});
export type PodcastState = z.infer<typeof PodcastState>;

export const PublishPodcastInput = z.object({ editRevision: z.number().int().positive() });
export type PublishPodcastInput = z.infer<typeof PublishPodcastInput>;

export const SermonPublishing = z.object({ clips: ClipsState, youtube: YouTubeState, podcast: PodcastState });
export type SermonPublishing = z.infer<typeof SermonPublishing>;

export const ApiError = z.object({ error: z.string(), details: z.unknown().optional() });
export type ApiError = z.infer<typeof ApiError>;

/**
 * AI usage totals. `costUsd` is the sum of what the Claude CLI reported per call (`total_cost_usd`): the API
 * list-price equivalent. The local CLI runs on a subscription that is not billed per call, so this is an estimate
 * of what the same calls would cost on the API.
 */
export const AiUsageTotals = z.object({
  calls: z.number().int(),
  failedCalls: z.number().int(),
  inputTokens: z.number(),
  outputTokens: z.number(),
  cacheReadTokens: z.number(),
  cacheCreationTokens: z.number(),
  costUsd: z.number(),
  durationMs: z.number(),
});
export type AiUsageTotals = z.infer<typeof AiUsageTotals>;

/** `GET /api/ai-usage?sermonId=…`: one sermon's AI usage (by feature) and the total across every sermon. */
export const AiUsageSummary = z.object({
  sermon: AiUsageTotals.extend({ byFeature: z.array(AiUsageTotals.extend({ feature: AiFeature })) }).nullable(),
  all: AiUsageTotals,
});
export type AiUsageSummary = z.infer<typeof AiUsageSummary>;
