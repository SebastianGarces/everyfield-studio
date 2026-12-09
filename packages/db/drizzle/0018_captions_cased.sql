-- Clips made before this stored their captions in capitals: they start false and the API recases them from the
-- transcript at start. Clips made from now on store the real case.
ALTER TABLE "clips" ADD COLUMN "captions_cased" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "clips" ALTER COLUMN "captions_cased" SET DEFAULT true;
