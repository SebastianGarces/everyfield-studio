ALTER TABLE "clips" ADD COLUMN "round" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "clips" ADD COLUMN "hand_edited_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "sermons" ADD COLUMN "clip_round" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
-- Clips made before this column: a caption fix or a trim is the only hand change that left a trace (each bumps
-- caption_revision). Title and post text edits from before can't be told apart from what AI wrote.
UPDATE "clips" SET "hand_edited_at" = "updated_at" WHERE "caption_revision" > 0;
