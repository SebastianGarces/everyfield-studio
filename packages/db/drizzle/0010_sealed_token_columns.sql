-- The tokens have been ciphertext since #22 (apps/api/src/youtube/token-vault.ts). A build from before #22 reads
-- "refresh_token", sends the ciphertext to Google as the token, gets invalid_grant and deletes the connection. With
-- the columns renamed, that build's query fails instead ("column does not exist") and the connection stays.
ALTER TABLE "youtube_connections" RENAME COLUMN "refresh_token" TO "refresh_token_sealed";--> statement-breakpoint
ALTER TABLE "youtube_connections" RENAME COLUMN "access_token" TO "access_token_sealed";
