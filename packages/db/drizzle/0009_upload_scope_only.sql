ALTER TABLE "youtube_connections" ALTER COLUMN "channel_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "youtube_connections" ALTER COLUMN "channel_title" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "youtube_connections" ADD COLUMN "google_email" text;--> statement-breakpoint
-- Connecting no longer reads the channel, so "no_channel" can no longer happen at connect time: forget old ones.
UPDATE "church_settings" SET "youtube_connect_problem" = NULL, "youtube_connect_problem_at" = NULL WHERE "youtube_connect_problem" = 'no_channel';
