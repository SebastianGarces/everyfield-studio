import { AI_FEATURES, BRAND_FONT_IDS, BUMPER_POSITIONS, CAPTION_PLACEMENTS, CAPTION_STYLE_IDS, CLIP_FRAMINGS, CLIP_STATUSES, JOB_KINDS, JOB_STATUSES, LOGO_POSITIONS, LOGO_SIZES, SCRIPTURE_DISPLAYS, SERMON_STATUSES, YOUTUBE_VISIBILITIES } from "@studio/shared";
import { sql } from "drizzle-orm";
import type { CaptionLine, Closing, EditReport, JobStep, StartPick, TimelineRegion, YouTubeConnectProblem, YouTubeSuggestion } from "@studio/shared";
import {
  bigint,
  boolean,
  check,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const sermonStatus = pgEnum("sermon_status", SERMON_STATUSES);
export const jobKind = pgEnum("job_kind", JOB_KINDS);
export const jobStatus = pgEnum("job_status", JOB_STATUSES);
export const clipStatus = pgEnum("clip_status", CLIP_STATUSES);
export const bumperPosition = pgEnum("bumper_position", BUMPER_POSITIONS);
export const clipFraming = pgEnum("clip_framing", CLIP_FRAMINGS);
export const aiFeature = pgEnum("ai_feature", AI_FEATURES);
export const youtubeVisibility = pgEnum("youtube_visibility", YOUTUBE_VISIBILITIES);
export const captionStyle = pgEnum("caption_style", CAPTION_STYLE_IDS);
export const brandFont = pgEnum("brand_font", BRAND_FONT_IDS);
export const scriptureDisplay = pgEnum("scripture_display", SCRIPTURE_DISPLAYS);
export const captionPlacement = pgEnum("caption_placement", CAPTION_PLACEMENTS);
export const logoPosition = pgEnum("logo_position", LOGO_POSITIONS);
export const logoSize = pgEnum("logo_size", LOGO_SIZES);

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

/** A church (the tenant). Every other row hangs off one. */
export const churches = pgTable("churches", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  /** Slugs this church had before a rename. Old podcast feed and episode URLs redirect (301) to the current slug. */
  formerSlugs: text("former_slugs").array().notNull().default(sql`'{}'::text[]`),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** Opening/closing bumper videos a church reuses across sermons. */
export const bumpers = pgTable(
  "bumpers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    churchId: uuid("church_id")
      .notNull()
      .references(() => churches.id, { onDelete: "cascade" }),
    position: bumperPosition("position").notNull(),
    name: text("name").notNull(),
    storageKey: text("storage_key").notNull(),
    durationSeconds: doublePrecision("duration_seconds"),
    /** Logo animations often have no audio track; the render adds silence for them. */
    hasAudio: boolean("has_audio").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [index("bumpers_church_idx").on(t.churchId), uniqueIndex("bumpers_storage_key_idx").on(t.storageKey)],
);

/** One row per church: publishing defaults and podcast feed metadata. */
/** What a highlight colour column may hold: a brand colour by role, or a lowercase hex. */
const HIGHLIGHT_COLOR_SQL = "'^(main|second|third|#[0-9a-f]{6})$'";

export const churchSettings = pgTable(
  "church_settings",
  {
  churchId: uuid("church_id")
    .primaryKey()
    .references(() => churches.id, { onDelete: "cascade" }),
  timezone: text("timezone").notNull().default("America/New_York"),
  defaultOpeningBumperId: uuid("default_opening_bumper_id").references(() => bumpers.id, { onDelete: "set null" }),
  defaultClosingBumperId: uuid("default_closing_bumper_id").references(() => bumpers.id, { onDelete: "set null" }),
  youtubeChannelId: text("youtube_channel_id"),
  /** Why the last Connect YouTube attempt failed; cleared when a connect succeeds or on Disconnect. */
  youtubeConnectProblem: text("youtube_connect_problem").$type<YouTubeConnectProblem>(),
  youtubeConnectProblemAt: timestamp("youtube_connect_problem_at", { withTimezone: true }),
  podcastTitle: text("podcast_title"),
  podcastDescription: text("podcast_description"),
  podcastAuthor: text("podcast_author"),
  podcastImageUrl: text("podcast_image_url"),
  podcastLanguage: text("podcast_language").notNull().default("en-us"),
  podcastCategory: text("podcast_category").notNull().default("Religion & Spirituality"),
  /** Apple subcategory under podcastCategory. */
  podcastSubcategory: text("podcast_subcategory").default("Christianity"),
  /** itunes:owner email: Spotify and Apple send the show-ownership code here. */
  podcastOwnerEmail: text("podcast_owner_email"),
  /**
   * The church's caption style: every new clip starts with it (copied onto the clip at Make clips, so changing it
   * later never changes a clip already made). Null: none picked yet, which is Captions only.
   */
  captionStyle: captionStyle("caption_style"),
  /** The top title with the church's style: null keeps the style's own default (on for Karaoke, On air, Clean, Glow). */
  captionShowTitle: boolean("caption_show_title"),
  /** Captions and title centred on the frame, or kept left of the Reels/Shorts buttons. Null: centred. */
  captionPlacement: captionPlacement("caption_placement"),
  /** Brand colours, 1 to 3 hex values: main (banners, boxes, spoken word), second (accents), third (saved for later). */
  brandColors: text("brand_colors").array().notNull().default(sql`'{}'::text[]`),
  /** The church's logo: a PNG in media storage, scaled down on upload. Drawn on clips while `brandLogoOn`, where `logoPosition` says. */
  brandLogoKey: text("brand_logo_key"),
  /** Off until a logo is uploaded; the pastor can then turn it off and on. */
  brandLogoOn: boolean("brand_logo_on").notNull().default(false),
  /** Where the logo sits and how big; Make clips copies both onto each new clip (like placement). Null: top left, small. */
  logoPosition: logoPosition("logo_position"),
  logoSize: logoSize("logo_size"),
  /**
   * The spoken word's highlight: a brand colour by role ("main", "second", "third", read from `brandColors` when drawn,
   * so editing that colour moves the highlight with it) or a custom lowercase hex. Null: "main". Copied onto new clips.
   */
  highlightColor: text("highlight_color"),
  /** A font from the bundled list for every style; null keeps each style's own font. */
  brandFont: brandFont("brand_font"),
  /** Who is speaking, on the On air lower third. A sermon's `speakerOverride` replaces it; both empty hides the name line. */
  speakerName: text("speaker_name"),
  updatedAt: updatedAt(),
},
  (t) => [check("church_settings_highlight_color_check", sql`${t.highlightColor} IS NULL OR ${t.highlightColor} ~ ${sql.raw(HIGHLIGHT_COLOR_SQL)}`)],
);

/** A sermon: the raw upload and everything produced from it. */
export const sermons = pgTable(
  "sermons",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    churchId: uuid("church_id")
      .notNull()
      .references(() => churches.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    /** Who preached: the podcast episode description and the YouTube and clip copy. Not the On air lower third. */
    preacher: text("preacher"),
    /**
     * The speaker name on this sermon's clips (the On air lower third), over the church's `speakerName`. Kept apart
     * from `preacher`, so changing or clearing it never changes the published copy.
     */
    speakerOverride: text("speaker_override"),
    preachedOn: date("preached_on", { mode: "string" }),
    status: sermonStatus("status").notNull().default("uploaded"),
    /** Bumpers chosen for this sermon (null = none). */
    openingBumperId: uuid("opening_bumper_id").references(() => bumpers.id, { onDelete: "set null" }),
    closingBumperId: uuid("closing_bumper_id").references(() => bumpers.id, { onDelete: "set null" }),
    rawStorageKey: text("raw_storage_key"),
    rawBytes: bigint("raw_bytes", { mode: "number" }),
    rawDurationSeconds: doublePrecision("raw_duration_seconds"),
    /**
     * Bumped each time an edit is started. A job carries the revision it renders; a job whose revision is
     * no longer current is superseded and never overwrites a newer result.
     */
    editRevision: integer("edit_revision").notNull().default(0),
    /**
     * Bumped by each finished Redo clips (or Redo this one). A redo job carries the round it makes; a second run of
     * a round that already landed changes nothing. Clips remember the round they were made in (`clips.round`).
     */
    clipRound: integer("clip_round").notNull().default(0),
    /** Where the sermon sits in the raw recording (seconds). What the next render uses; nudges change these. */
    sermonStartSeconds: doublePrecision("sermon_start_seconds"),
    sermonEndSeconds: doublePrecision("sermon_end_seconds"),
    /** What detection found, kept so the UI can show how far a nudge moved it. */
    detectedStartSeconds: doublePrecision("detected_start_seconds"),
    detectedEndSeconds: doublePrecision("detected_end_seconds"),
    boundaryMethod: text("boundary_method").$type<EditReport["boundaryMethod"]>(),
    /** Stored analysis of the raw audio (speech/music/silence), reused by re-renders after a nudge. */
    analysisStorageKey: text("analysis_storage_key"),
    /** Where the sermon starts and the other likely starts, set by each full edit (a nudge keeps it). */
    startPick: jsonb("start_pick").$type<StartPick>(),
    /** The benediction the last full edit kept after the sermon (null: none, or the sermon ends on it). A nudge keeps it. */
    closing: jsonb("closing").$type<Closing>(),
    timeline: jsonb("timeline").$type<TimelineRegion[]>(),
    editReport: jsonb("edit_report").$type<EditReport>(),
    masterStorageKey: text("master_storage_key"),
    audioStorageKey: text("audio_storage_key"),
    audioBytes: integer("audio_bytes"),
    durationSeconds: doublePrecision("duration_seconds"),
    youtubeVideoId: text("youtube_video_id"),
    youtubeTitle: text("youtube_title"),
    /** What the video was posted as, and (Publish on) when YouTube makes it public. Saved with the upload session. */
    youtubeVisibility: youtubeVisibility("youtube_visibility"),
    youtubePublishAt: timestamp("youtube_publish_at", { withTimezone: true }),
    /** The channel the video went to, from the upload's answer (kept per video: a later connection may be another channel). */
    youtubeChannelId: text("youtube_channel_id"),
    youtubeChannelTitle: text("youtube_channel_title"),
    /** The custom thumbnail chosen for the YouTube post (a picked frame or an uploaded JPG/PNG), and the frame's time. */
    youtubeThumbnailKey: text("youtube_thumbnail_key"),
    youtubeThumbnailFrameSeconds: doublePrecision("youtube_thumbnail_frame_seconds"),
    /** After posting: when YouTube took the thumbnail, or why it didn't (the video is published either way). */
    youtubeThumbnailSetAt: timestamp("youtube_thumbnail_set_at", { withTimezone: true }),
    youtubeThumbnailError: text("youtube_thumbnail_error"),
    /** AI-written YouTube title and description (made with the clips); prefills the publish form for its revision. */
    youtubeSuggestion: jsonb("youtube_suggestion").$type<YouTubeSuggestion>(),
    /** The edit revision that went to YouTube. */
    youtubeEditRevision: integer("youtube_edit_revision"),
    /**
     * The resumable upload session in flight. Saved before any bytes are sent so a retried job resumes (or
     * finds the finished video) instead of creating a second video.
     */
    youtubeUploadUri: text("youtube_upload_uri"),
    podcastPublishedAt: timestamp("podcast_published_at", { withTimezone: true }),
    /** The edit revision the episode audio was made from. */
    podcastEditRevision: integer("podcast_edit_revision"),
    audioDurationSeconds: doublePrecision("audio_duration_seconds"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("sermons_church_created_idx").on(t.churchId, t.createdAt),
    // One sermon per raw upload: creating a sermon twice from the same upload returns the first.
    uniqueIndex("sermons_raw_storage_key_idx").on(t.rawStorageKey),
  ],
);

/** A 9:16 vertical reel cut from a sermon's master edit. */
export const clips = pgTable(
  "clips",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sermonId: uuid("sermon_id")
      .notNull()
      .references(() => sermons.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    startSeconds: doublePrecision("start_seconds").notNull(),
    endSeconds: doublePrecision("end_seconds").notNull(),
    status: clipStatus("status").notNull().default("pending"),
    storageKey: text("storage_key"),
    /** The sermon edit revision whose master the clip is cut from (times are in that master). */
    editRevision: integer("edit_revision").notNull().default(0),
    /** Why the picker chose it, shown to the pastor. */
    reason: text("reason"),
    /** The rule picker's score, or the AI judge's rubric total (5–25) when the judge chose the clip. */
    score: doublePrecision("score"),
    /** Caption lines, timed from the clip start. Text is editable; timings come from the transcript. */
    captions: jsonb("captions").$type<CaptionLine[]>().notNull().default([]),
    /**
     * True when `captions` hold their real case (as transcribed or typed). False on clips made before that, whose
     * captions were stored in capitals: the API recases them from the transcript at start (`caseLegacyCaptions`).
     */
    captionsCased: boolean("captions_cased").notNull().default(true),
    /**
     * The captions as stored before the start-up recase changed them (capitals), kept so the recase can be undone
     * exactly (`REVERT_RECASE_SQL`). Null on clips never recased, and cleared by any later caption edit or trim.
     */
    captionsBeforeRecase: jsonb("captions_before_recase").$type<CaptionLine[]>(),
    /** Post text with hashtags for Instagram/TikTok/Shorts: AI-written, then the pastor's edits. */
    socialCaption: text("social_caption"),
    captionRevision: integer("caption_revision").notNull().default(0),
    /** The sermon's `clipRound` when Make clips or Redo made this clip. Older than the sermon's round: kept by a redo. */
    round: integer("round").notNull().default(0),
    /**
     * When the pastor last changed the clip by hand (caption words, trim, title or post text). Redo clips keeps
     * such a clip ("Kept (edited)"); null for a clip as Studio made it.
     */
    handEditedAt: timestamp("hand_edited_at", { withTimezone: true }),
    /** Found once per clip from where the motion is (null until the first render), kept across caption fixes. */
    framing: clipFraming("framing"),
    /** Left edge of the steady 9:16 crop in master pixels, when `framing` is `crop`. */
    cropX: integer("crop_x"),
    lastError: text("last_error"),
    /**
     * The clip's caption style. Make clips copies the church's style here, so a later church default never changes it;
     * "Use for this clip only" sets just this clip. Null on clips made before styles: they follow the church's style.
     */
    captionStyle: captionStyle("caption_style"),
    /** Top title on or off; null keeps the style's default. */
    showTitle: boolean("show_title"),
    /**
     * Centred or clear of the app buttons. Make clips copies the church's here (like the style); the style picker's
     * Save sets it. Null only on clips made before placement existed: they follow the church's (else centred).
     */
    captionPlacement: captionPlacement("caption_placement"),
    /**
     * The logo's position and size. Make clips copies the church's here (like placement), so a later Branding change
     * never moves the logo on a clip already made. Null only on clips made before these existed: they follow the
     * church's until the clip's look is saved, which copies the church's onto it.
     */
    logoPosition: logoPosition("logo_position"),
    logoSize: logoSize("logo_size"),
    /** The highlight colour, copied from the church's at Make clips like the logo's. Null: follows the church's. */
    highlightColor: text("highlight_color"),
    /** The scripture extra: off, a corner tag or a card. The reference is AI-suggested at Make clips; the pastor edits it. */
    scriptureDisplay: scriptureDisplay("scripture_display").notNull().default("off"),
    scriptureReference: text("scripture_reference"),
    /** The verse as the preacher reads it in the clip, shown on the card (never written by the AI from memory). */
    scriptureText: text("scripture_text"),
    /**
     * A shorter overlay title, drawn only when the title can't fit on 2 lines (the full title stays in the post text),
     * and the title it shortens: a title edited since makes it stale, and the next render asks for a new one.
     */
    shortTitle: text("short_title"),
    shortTitleFor: text("short_title_for"),
    /** The clip on YouTube, once posted. */
    youtubeVideoId: text("youtube_video_id"),
    youtubeTitle: text("youtube_title"),
    youtubeVisibility: youtubeVisibility("youtube_visibility"),
    youtubePublishAt: timestamp("youtube_publish_at", { withTimezone: true }),
    /** The channel the clip went to, from the upload's answer. */
    youtubeChannelId: text("youtube_channel_id"),
    youtubeChannelTitle: text("youtube_channel_title"),
    /** The caption revision (render) that was posted, or is being posted. */
    youtubeCaptionRevision: integer("youtube_caption_revision"),
    /** The resumable upload session in flight, saved before any bytes go out so a retry resumes it. */
    youtubeUploadUri: text("youtube_upload_uri"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("clips_sermon_idx").on(t.sermonId),
    check("clips_range_check", sql`${t.endSeconds} > ${t.startSeconds} AND ${t.startSeconds} >= 0`),
    check("clips_highlight_color_check", sql`${t.highlightColor} IS NULL OR ${t.highlightColor} ~ ${sql.raw(HIGHLIGHT_COLOR_SQL)}`),
  ],
);

/** A church's connected YouTube channel (OAuth, upload scope). Tokens are stored encrypted in the local database. */
export const youtubeConnections = pgTable("youtube_connections", {
  churchId: uuid("church_id")
    .primaryKey()
    .references(() => churches.id, { onDelete: "cascade" }),
  /** The Google account that signed in (the ID token's email); null on connections made before it was kept. */
  googleEmail: text("google_email"),
  /** The channel posts go to: unknown until the first upload, whose answer names it (Studio doesn't read channels). */
  channelId: text("channel_id"),
  channelTitle: text("channel_title"),
  /**
   * Both tokens are AES-256-GCM ciphertext (`v1:…`), never plain: seal and open them with `apps/api/src/youtube/token-vault.ts`.
   * The columns are named `*_sealed` so a build from before encryption, which selects `refresh_token`, fails to read
   * them instead of sending the ciphertext to Google and deleting the connection on its invalid_grant (0010).
   */
  refreshToken: text("refresh_token_sealed").notNull(),
  accessToken: text("access_token_sealed"),
  accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
  scope: text("scope"),
  /**
   * When the pastor confirmed the first Public or Unlisted post while the channel was still unknown. Asked once per
   * connection: connecting again clears it.
   */
  publicPostConfirmedAt: timestamp("public_post_confirmed_at", { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/**
 * Postgres-backed job queue. Workers claim with FOR UPDATE SKIP LOCKED.
 * `idempotencyKey` makes enqueueing the same work twice a no-op (e.g. `youtube_upload:<sermonId>`).
 */
export const processingJobs = pgTable(
  "processing_jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sermonId: uuid("sermon_id")
      .notNull()
      .references(() => sermons.id, { onDelete: "cascade" }),
    clipId: uuid("clip_id").references(() => clips.id, { onDelete: "cascade" }),
    kind: jobKind("kind").notNull(),
    status: jobStatus("status").notNull().default("queued"),
    idempotencyKey: text("idempotency_key").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
    result: jsonb("result").$type<Record<string, unknown>>(),
    /** Live step status for the UI, written as the handler goes. */
    steps: jsonb("steps").$type<JobStep[]>().notNull().default([]),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(3),
    runAfter: timestamp("run_after", { withTimezone: true }).notNull().defaultNow(),
    lockedBy: text("locked_by"),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    lastError: text("last_error"),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("processing_jobs_idempotency_key_idx").on(t.idempotencyKey),
    index("processing_jobs_claim_idx").on(t.status, t.runAfter),
    index("processing_jobs_sermon_idx").on(t.sermonId),
  ],
);

/**
 * One row per language-model call (the clip judge, publishing copy, anything later), written by the one wrapper
 * every call goes through (`apps/api/src/ai/metered.ts`), whether the call worked or not. `cost_usd` is what the
 * Claude CLI reports (`total_cost_usd`): the API list-price equivalent. The local CLI runs on a subscription that
 * is not billed per call, so this is an estimate of what the same calls would cost on the API.
 */
export const aiUsage = pgTable(
  "ai_usage",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    feature: aiFeature("feature").notNull(),
    /** Null for calls outside a sermon (the eval script). History outlives a deleted sermon. */
    sermonId: uuid("sermon_id").references(() => sermons.id, { onDelete: "set null" }),
    /** The backend, e.g. "Claude haiku (local CLI)". */
    backend: text("backend").notNull(),
    /** The model id(s) the CLI reported, e.g. "claude-haiku-5-5"; null when the call never answered. */
    model: text("model"),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    cacheReadTokens: integer("cache_read_tokens"),
    cacheCreationTokens: integer("cache_creation_tokens"),
    costUsd: doublePrecision("cost_usd"),
    durationMs: integer("duration_ms").notNull(),
    ok: boolean("ok").notNull(),
    error: text("error"),
    createdAt: createdAt(),
  },
  (t) => [index("ai_usage_sermon_idx").on(t.sermonId), index("ai_usage_created_idx").on(t.createdAt)],
);

export type Church = typeof churches.$inferSelect;
export type ChurchSettings = typeof churchSettings.$inferSelect;
export type Bumper = typeof bumpers.$inferSelect;
export type Sermon = typeof sermons.$inferSelect;
export type NewSermon = typeof sermons.$inferInsert;
export type Clip = typeof clips.$inferSelect;
export type YouTubeConnection = typeof youtubeConnections.$inferSelect;
export type ProcessingJob = typeof processingJobs.$inferSelect;
export type NewProcessingJob = typeof processingJobs.$inferInsert;
export type AiUsage = typeof aiUsage.$inferSelect;
export type NewAiUsage = typeof aiUsage.$inferInsert;
