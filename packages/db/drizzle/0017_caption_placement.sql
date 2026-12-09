CREATE TYPE "public"."caption_placement" AS ENUM('center', 'clearButtons');--> statement-breakpoint
ALTER TABLE "church_settings" ADD COLUMN "caption_placement" "caption_placement";--> statement-breakpoint
ALTER TABLE "clips" ADD COLUMN "caption_placement" "caption_placement";