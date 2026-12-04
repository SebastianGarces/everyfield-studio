CREATE TYPE "public"."clip_framing" AS ENUM('crop', 'fit');--> statement-breakpoint
ALTER TYPE "public"."job_kind" ADD VALUE 'make_clips';--> statement-breakpoint
CREATE TABLE "youtube_connections" (
	"church_id" uuid PRIMARY KEY NOT NULL,
	"channel_id" text NOT NULL,
	"channel_title" text NOT NULL,
	"refresh_token" text NOT NULL,
	"access_token" text,
	"access_token_expires_at" timestamp with time zone,
	"scope" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "church_settings" ADD COLUMN "podcast_subcategory" text DEFAULT 'Christianity';--> statement-breakpoint
ALTER TABLE "church_settings" ADD COLUMN "podcast_owner_email" text;--> statement-breakpoint
ALTER TABLE "clips" ADD COLUMN "edit_revision" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "clips" ADD COLUMN "reason" text;--> statement-breakpoint
ALTER TABLE "clips" ADD COLUMN "score" double precision;--> statement-breakpoint
ALTER TABLE "clips" ADD COLUMN "captions" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "clips" ADD COLUMN "caption_revision" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "clips" ADD COLUMN "framing" "clip_framing";--> statement-breakpoint
ALTER TABLE "clips" ADD COLUMN "crop_x" integer;--> statement-breakpoint
ALTER TABLE "clips" ADD COLUMN "last_error" text;--> statement-breakpoint
ALTER TABLE "sermons" ADD COLUMN "youtube_title" text;--> statement-breakpoint
ALTER TABLE "sermons" ADD COLUMN "youtube_edit_revision" integer;--> statement-breakpoint
ALTER TABLE "sermons" ADD COLUMN "youtube_upload_uri" text;--> statement-breakpoint
ALTER TABLE "sermons" ADD COLUMN "podcast_edit_revision" integer;--> statement-breakpoint
ALTER TABLE "sermons" ADD COLUMN "audio_duration_seconds" double precision;--> statement-breakpoint
ALTER TABLE "youtube_connections" ADD CONSTRAINT "youtube_connections_church_id_churches_id_fk" FOREIGN KEY ("church_id") REFERENCES "public"."churches"("id") ON DELETE cascade ON UPDATE no action;