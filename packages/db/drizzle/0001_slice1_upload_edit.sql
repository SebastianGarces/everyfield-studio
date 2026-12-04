ALTER TABLE "bumpers" ADD COLUMN "has_audio" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "processing_jobs" ADD COLUMN "steps" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "sermons" ADD COLUMN "raw_bytes" bigint;--> statement-breakpoint
ALTER TABLE "sermons" ADD COLUMN "raw_duration_seconds" double precision;--> statement-breakpoint
ALTER TABLE "sermons" ADD COLUMN "edit_revision" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "sermons" ADD COLUMN "sermon_start_seconds" double precision;--> statement-breakpoint
ALTER TABLE "sermons" ADD COLUMN "sermon_end_seconds" double precision;--> statement-breakpoint
ALTER TABLE "sermons" ADD COLUMN "detected_start_seconds" double precision;--> statement-breakpoint
ALTER TABLE "sermons" ADD COLUMN "detected_end_seconds" double precision;--> statement-breakpoint
ALTER TABLE "sermons" ADD COLUMN "boundary_method" text;--> statement-breakpoint
ALTER TABLE "sermons" ADD COLUMN "analysis_storage_key" text;--> statement-breakpoint
ALTER TABLE "sermons" ADD COLUMN "timeline" jsonb;--> statement-breakpoint
ALTER TABLE "sermons" ADD COLUMN "edit_report" jsonb;--> statement-breakpoint
CREATE UNIQUE INDEX "bumpers_storage_key_idx" ON "bumpers" USING btree ("storage_key");--> statement-breakpoint
CREATE UNIQUE INDEX "sermons_raw_storage_key_idx" ON "sermons" USING btree ("raw_storage_key");