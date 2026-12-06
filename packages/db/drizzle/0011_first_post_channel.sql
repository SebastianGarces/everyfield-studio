ALTER TABLE "clips" ADD COLUMN "youtube_channel_id" text;--> statement-breakpoint
ALTER TABLE "clips" ADD COLUMN "youtube_channel_title" text;--> statement-breakpoint
ALTER TABLE "sermons" ADD COLUMN "youtube_channel_id" text;--> statement-breakpoint
ALTER TABLE "sermons" ADD COLUMN "youtube_channel_title" text;--> statement-breakpoint
ALTER TABLE "youtube_connections" ADD COLUMN "public_post_confirmed_at" timestamp with time zone;