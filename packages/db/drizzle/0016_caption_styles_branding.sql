CREATE TYPE "public"."brand_font" AS ENUM('Montserrat', 'Poppins', 'Inter', 'Anton', 'Playfair');--> statement-breakpoint
CREATE TYPE "public"."caption_style" AS ENUM('CaptionsOnly', 'KaraokeBanner', 'Bold', 'Pop', 'Clean', 'OnAir', 'Glow');--> statement-breakpoint
CREATE TYPE "public"."scripture_display" AS ENUM('off', 'tag', 'card');--> statement-breakpoint
ALTER TYPE "public"."ai_feature" ADD VALUE 'short_title';--> statement-breakpoint
ALTER TABLE "church_settings" ADD COLUMN "caption_style" "caption_style";--> statement-breakpoint
ALTER TABLE "church_settings" ADD COLUMN "caption_show_title" boolean;--> statement-breakpoint
ALTER TABLE "church_settings" ADD COLUMN "brand_colors" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "church_settings" ADD COLUMN "brand_logo_key" text;--> statement-breakpoint
ALTER TABLE "church_settings" ADD COLUMN "brand_logo_on" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "church_settings" ADD COLUMN "brand_font" "brand_font";--> statement-breakpoint
ALTER TABLE "church_settings" ADD COLUMN "speaker_name" text;--> statement-breakpoint
ALTER TABLE "clips" ADD COLUMN "caption_style" "caption_style";--> statement-breakpoint
ALTER TABLE "clips" ADD COLUMN "show_title" boolean;--> statement-breakpoint
ALTER TABLE "clips" ADD COLUMN "scripture_display" "scripture_display" DEFAULT 'off' NOT NULL;--> statement-breakpoint
ALTER TABLE "clips" ADD COLUMN "scripture_reference" text;--> statement-breakpoint
ALTER TABLE "clips" ADD COLUMN "scripture_text" text;--> statement-breakpoint
ALTER TABLE "clips" ADD COLUMN "short_title" text;--> statement-breakpoint
ALTER TABLE "clips" ADD COLUMN "short_title_for" text;--> statement-breakpoint
ALTER TABLE "sermons" ADD COLUMN "speaker_override" text;