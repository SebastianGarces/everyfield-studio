CREATE TYPE "public"."youtube_visibility" AS ENUM('private', 'unlisted', 'public');--> statement-breakpoint
ALTER TABLE "clips" ADD COLUMN "youtube_visibility" "youtube_visibility";--> statement-breakpoint
ALTER TABLE "clips" ADD COLUMN "youtube_publish_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "sermons" ADD COLUMN "youtube_visibility" "youtube_visibility";--> statement-breakpoint
ALTER TABLE "sermons" ADD COLUMN "youtube_publish_at" timestamp with time zone;