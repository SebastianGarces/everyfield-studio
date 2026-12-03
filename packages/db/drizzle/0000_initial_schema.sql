CREATE TYPE "public"."bumper_position" AS ENUM('opening', 'closing');--> statement-breakpoint
CREATE TYPE "public"."clip_status" AS ENUM('pending', 'rendering', 'ready', 'failed');--> statement-breakpoint
CREATE TYPE "public"."job_kind" AS ENUM('auto_edit', 'youtube_upload', 'podcast_publish', 'reel_render');--> statement-breakpoint
CREATE TYPE "public"."job_status" AS ENUM('queued', 'running', 'succeeded', 'failed', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."sermon_status" AS ENUM('uploaded', 'processing', 'ready', 'failed');--> statement-breakpoint
CREATE TABLE "bumpers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"church_id" uuid NOT NULL,
	"position" "bumper_position" NOT NULL,
	"name" text NOT NULL,
	"storage_key" text NOT NULL,
	"duration_seconds" double precision,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "church_settings" (
	"church_id" uuid PRIMARY KEY NOT NULL,
	"timezone" text DEFAULT 'America/New_York' NOT NULL,
	"default_opening_bumper_id" uuid,
	"default_closing_bumper_id" uuid,
	"youtube_channel_id" text,
	"podcast_title" text,
	"podcast_description" text,
	"podcast_author" text,
	"podcast_image_url" text,
	"podcast_language" text DEFAULT 'en-us' NOT NULL,
	"podcast_category" text DEFAULT 'Religion & Spirituality' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "churches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "churches_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "clips" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sermon_id" uuid NOT NULL,
	"title" text NOT NULL,
	"start_seconds" double precision NOT NULL,
	"end_seconds" double precision NOT NULL,
	"status" "clip_status" DEFAULT 'pending' NOT NULL,
	"storage_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "clips_range_check" CHECK ("clips"."end_seconds" > "clips"."start_seconds" AND "clips"."start_seconds" >= 0)
);
--> statement-breakpoint
CREATE TABLE "processing_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sermon_id" uuid NOT NULL,
	"clip_id" uuid,
	"kind" "job_kind" NOT NULL,
	"status" "job_status" DEFAULT 'queued' NOT NULL,
	"idempotency_key" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"result" jsonb,
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 3 NOT NULL,
	"run_after" timestamp with time zone DEFAULT now() NOT NULL,
	"locked_by" text,
	"locked_at" timestamp with time zone,
	"last_error" text,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sermons" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"church_id" uuid NOT NULL,
	"title" text NOT NULL,
	"preacher" text,
	"preached_on" date,
	"status" "sermon_status" DEFAULT 'uploaded' NOT NULL,
	"opening_bumper_id" uuid,
	"closing_bumper_id" uuid,
	"raw_storage_key" text,
	"master_storage_key" text,
	"audio_storage_key" text,
	"audio_bytes" integer,
	"duration_seconds" double precision,
	"youtube_video_id" text,
	"podcast_published_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "bumpers" ADD CONSTRAINT "bumpers_church_id_churches_id_fk" FOREIGN KEY ("church_id") REFERENCES "public"."churches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "church_settings" ADD CONSTRAINT "church_settings_church_id_churches_id_fk" FOREIGN KEY ("church_id") REFERENCES "public"."churches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "church_settings" ADD CONSTRAINT "church_settings_default_opening_bumper_id_bumpers_id_fk" FOREIGN KEY ("default_opening_bumper_id") REFERENCES "public"."bumpers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "church_settings" ADD CONSTRAINT "church_settings_default_closing_bumper_id_bumpers_id_fk" FOREIGN KEY ("default_closing_bumper_id") REFERENCES "public"."bumpers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "clips" ADD CONSTRAINT "clips_sermon_id_sermons_id_fk" FOREIGN KEY ("sermon_id") REFERENCES "public"."sermons"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "processing_jobs" ADD CONSTRAINT "processing_jobs_sermon_id_sermons_id_fk" FOREIGN KEY ("sermon_id") REFERENCES "public"."sermons"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "processing_jobs" ADD CONSTRAINT "processing_jobs_clip_id_clips_id_fk" FOREIGN KEY ("clip_id") REFERENCES "public"."clips"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sermons" ADD CONSTRAINT "sermons_church_id_churches_id_fk" FOREIGN KEY ("church_id") REFERENCES "public"."churches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sermons" ADD CONSTRAINT "sermons_opening_bumper_id_bumpers_id_fk" FOREIGN KEY ("opening_bumper_id") REFERENCES "public"."bumpers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sermons" ADD CONSTRAINT "sermons_closing_bumper_id_bumpers_id_fk" FOREIGN KEY ("closing_bumper_id") REFERENCES "public"."bumpers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bumpers_church_idx" ON "bumpers" USING btree ("church_id");--> statement-breakpoint
CREATE INDEX "clips_sermon_idx" ON "clips" USING btree ("sermon_id");--> statement-breakpoint
CREATE UNIQUE INDEX "processing_jobs_idempotency_key_idx" ON "processing_jobs" USING btree ("idempotency_key");--> statement-breakpoint
CREATE INDEX "processing_jobs_claim_idx" ON "processing_jobs" USING btree ("status","run_after");--> statement-breakpoint
CREATE INDEX "processing_jobs_sermon_idx" ON "processing_jobs" USING btree ("sermon_id");--> statement-breakpoint
CREATE INDEX "sermons_church_created_idx" ON "sermons" USING btree ("church_id","created_at");