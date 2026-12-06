ALTER TYPE "public"."ai_feature" ADD VALUE 'sermon_start';--> statement-breakpoint
ALTER TABLE "sermons" ADD COLUMN "start_pick" jsonb;