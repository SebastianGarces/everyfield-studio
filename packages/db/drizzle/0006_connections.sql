ALTER TYPE "public"."job_kind" ADD VALUE 'clip_youtube_upload';--> statement-breakpoint
ALTER TABLE "church_settings" ADD COLUMN "youtube_connect_problem" text;--> statement-breakpoint
ALTER TABLE "church_settings" ADD COLUMN "youtube_connect_problem_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "clips" ADD COLUMN "youtube_video_id" text;--> statement-breakpoint
ALTER TABLE "clips" ADD COLUMN "youtube_title" text;--> statement-breakpoint
ALTER TABLE "clips" ADD COLUMN "youtube_caption_revision" integer;--> statement-breakpoint
ALTER TABLE "clips" ADD COLUMN "youtube_upload_uri" text;