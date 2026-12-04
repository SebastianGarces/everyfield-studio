ALTER TABLE "sermons" ADD COLUMN "youtube_thumbnail_key" text;--> statement-breakpoint
ALTER TABLE "sermons" ADD COLUMN "youtube_thumbnail_frame_seconds" double precision;--> statement-breakpoint
ALTER TABLE "sermons" ADD COLUMN "youtube_thumbnail_set_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "sermons" ADD COLUMN "youtube_thumbnail_error" text;