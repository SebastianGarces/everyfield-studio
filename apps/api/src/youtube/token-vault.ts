import { type Db, youtubeConnections } from "@studio/db";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { chmodSync, closeSync, linkSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { and, eq } from "drizzle-orm";

/**
 * YouTube tokens are stored encrypted (AES-256-GCM) in the local database. The key is 32 random bytes that Studio
 * makes on first run and keeps in a file only this user can read (0600), outside the repository and never in `.env`:
 * `$STUDIO_TOKEN_KEY_FILE`, else `~/.config/everyfield-studio/token.key`.
 *
 * Stored form: `v1:` + base64url(12-byte IV | ciphertext | 16-byte tag). The church id and column name are bound in
 * as associated data, so a sealed token copied onto another church's row, or into the other column, won't open.
 * A value without the `v1:` prefix is a token from before encryption: `open` returns it as is, and
 * `sealPlainTokens` (run at startup) encrypts it in place.
 */

const PREFIX = "v1:";
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;

export type TokenField = "refresh_token" | "access_token";

export interface TokenVault {
  /** Encrypt a token for one church's row and column. */
  seal(plain: string, churchId: string, field: TokenField): string;
  /** Decrypt a stored token. Throws `TokenVaultError` when it can't be opened (a different key, or tampered). */
  open(stored: string, churchId: string, field: TokenField): string;
}

export class TokenVaultError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TokenVaultError";
  }
}

export const isSealed = (stored: string) => stored.startsWith(PREFIX);

const aad = (churchId: string, field: TokenField) => Buffer.from(`youtube_connections.${field}:${churchId}`);

export function tokenVault(key: Uint8Array): TokenVault {
  if (key.length !== KEY_BYTES) throw new TokenVaultError(`The token key must be ${KEY_BYTES} bytes, not ${key.length}.`);
  return {
    seal(plain, churchId, field) {
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      cipher.setAAD(aad(churchId, field));
      const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
      return PREFIX + Buffer.concat([iv, body, cipher.getAuthTag()]).toString("base64url");
    },
    open(stored, churchId, field) {
      if (!isSealed(stored)) return stored; // from before encryption; sealPlainTokens rewrites it
      const raw = Buffer.from(stored.slice(PREFIX.length), "base64url");
      if (raw.length < IV_BYTES + TAG_BYTES) throw new TokenVaultError("A stored YouTube token is damaged.");
      try {
        const decipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0, IV_BYTES));
        decipher.setAAD(aad(churchId, field));
        decipher.setAuthTag(raw.subarray(raw.length - TAG_BYTES));
        return Buffer.concat([decipher.update(raw.subarray(IV_BYTES, raw.length - TAG_BYTES)), decipher.final()]).toString("utf8");
      } catch {
        throw new TokenVaultError("A stored YouTube token can't be opened with this computer's token key (the key file changed, or the token was altered).");
      }
    },
  };
}

/** The repository root: the key file must not be inside it, where it could be committed. */
const REPO_ROOT = resolve(import.meta.dir, "../../../..");

export function tokenKeyPath(env: Record<string, string | undefined> = process.env): string {
  const configured = env.STUDIO_TOKEN_KEY_FILE?.trim();
  if (configured) return resolve(configured);
  const config = env.XDG_CONFIG_HOME?.trim() || join(homedir(), ".config");
  return join(config, "everyfield-studio", "token.key");
}

/**
 * Read the token key, or make one on first run. Safe when the API and the worker start at the same moment: the new
 * key is written to a private temp file and linked into place, which fails if another process got there first,
 * and then that process's key is read.
 */
export function loadTokenKey(path = tokenKeyPath()): Uint8Array {
  const inRepo = relative(REPO_ROOT, path);
  if (!inRepo.startsWith("..") && !inRepo.startsWith("/")) {
    throw new TokenVaultError(`The token key file ${path} is inside the repository. Keep it outside, e.g. ~/.config/everyfield-studio/token.key.`);
  }
  try {
    return readKey(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  const fd = openSync(tmp, "wx", 0o600);
  try {
    writeSync(fd, `${randomBytes(KEY_BYTES).toString("base64")}\n`);
  } finally {
    closeSync(fd);
  }
  try {
    linkSync(tmp, path);
    console.log(`studio: made a new YouTube token key at ${path}`);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
  } finally {
    unlinkSync(tmp);
  }
  return readKey(path);
}

function readKey(path: string): Uint8Array {
  // Only this user may read it; tighten a key file someone loosened by hand.
  if ((statSync(path).mode & 0o077) !== 0) chmodSync(path, 0o600);
  const key = Buffer.from(readFileSync(path, "utf8").trim(), "base64");
  if (key.length !== KEY_BYTES) throw new TokenVaultError(`The token key file ${path} doesn't hold a ${KEY_BYTES}-byte key. Move it aside and restart: Studio makes a new one, and YouTube needs to be connected again.`);
  return key;
}

/** The vault for this computer: its key file, made on first run. */
export function loadTokenVault(path = tokenKeyPath()): TokenVault {
  return tokenVault(loadTokenKey(path));
}

/**
 * Encrypt every token still stored as plain text (connections made before encryption). Run at startup; running it
 * again changes nothing. Each row is rewritten only if it still holds the plain values it read, so a refresh saved
 * in between is never overwritten. Returns how many rows it sealed.
 */
export async function sealPlainTokens(db: Db, vault: TokenVault): Promise<number> {
  const rows = await db.select({ churchId: youtubeConnections.churchId, refreshToken: youtubeConnections.refreshToken, accessToken: youtubeConnections.accessToken }).from(youtubeConnections);
  let sealed = 0;
  for (const row of rows) {
    const plainRefresh = !isSealed(row.refreshToken);
    const plainAccess = row.accessToken != null && !isSealed(row.accessToken);
    if (!plainRefresh && !plainAccess) continue;
    const updated = await db
      .update(youtubeConnections)
      .set({
        refreshToken: plainRefresh ? vault.seal(row.refreshToken, row.churchId, "refresh_token") : row.refreshToken,
        accessToken: plainAccess ? vault.seal(row.accessToken!, row.churchId, "access_token") : row.accessToken,
      })
      .where(
        and(
          eq(youtubeConnections.churchId, row.churchId),
          eq(youtubeConnections.refreshToken, row.refreshToken),
          row.accessToken == null ? undefined : eq(youtubeConnections.accessToken, row.accessToken),
        ),
      )
      .returning({ churchId: youtubeConnections.churchId });
    sealed += updated.length;
  }
  return sealed;
}
