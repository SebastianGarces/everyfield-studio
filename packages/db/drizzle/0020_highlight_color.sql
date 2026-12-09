ALTER TABLE "church_settings" ADD COLUMN "highlight_color" text;--> statement-breakpoint
ALTER TABLE "clips" ADD COLUMN "highlight_color" text;--> statement-breakpoint
ALTER TABLE "church_settings" ADD CONSTRAINT "church_settings_highlight_color_check" CHECK ("church_settings"."highlight_color" IS NULL OR "church_settings"."highlight_color" ~ '^(main|second|third|#[0-9a-f]{6})$');--> statement-breakpoint
ALTER TABLE "clips" ADD CONSTRAINT "clips_highlight_color_check" CHECK ("clips"."highlight_color" IS NULL OR "clips"."highlight_color" ~ '^(main|second|third|#[0-9a-f]{6})$');