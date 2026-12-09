-- Clips made before this stored their captions in capitals: they start false and the API recases them from the
-- transcript at start. Clips made from now on store the real case. captions_before_recase keeps what the recase
-- replaced, so it can be undone exactly.
ALTER TABLE "clips" ADD COLUMN "captions_cased" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "clips" ALTER COLUMN "captions_cased" SET DEFAULT true;--> statement-breakpoint
ALTER TABLE "clips" ADD COLUMN "captions_before_recase" jsonb;
