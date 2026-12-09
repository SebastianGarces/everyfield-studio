CREATE TYPE "public"."logo_position" AS ENUM('topLeft', 'topCenter', 'topRight', 'bottomLeft', 'bottomRight');--> statement-breakpoint
CREATE TYPE "public"."logo_size" AS ENUM('small', 'medium', 'large');--> statement-breakpoint
ALTER TABLE "church_settings" ADD COLUMN "logo_position" "logo_position";--> statement-breakpoint
ALTER TABLE "church_settings" ADD COLUMN "logo_size" "logo_size";--> statement-breakpoint
ALTER TABLE "clips" ADD COLUMN "logo_position" "logo_position";--> statement-breakpoint
ALTER TABLE "clips" ADD COLUMN "logo_size" "logo_size";