import type { Db } from "@studio/db";
import { youtubeFromEnv, type YouTubeApi } from "./google.ts";
import { loadTokenVault, sealPlainTokens } from "./token-vault.ts";

/**
 * Every entry point calls this before serving or working: load this computer's token key (made on first run),
 * encrypt any YouTube tokens still stored as plain text, then build the Google API config (null when the client
 * id and secret aren't set). The plain-text sweep runs even then, so no token sits unencrypted.
 */
export async function startYouTube(db: Db): Promise<YouTubeApi | null> {
  const vault = loadTokenVault();
  const sealed = await sealPlainTokens(db, vault);
  if (sealed) console.log(`studio: encrypted the stored YouTube tokens of ${sealed} connection${sealed === 1 ? "" : "s"}`);
  return youtubeFromEnv(vault);
}
