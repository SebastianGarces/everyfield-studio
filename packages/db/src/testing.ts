import postgres from "postgres";
import { createDb, type Db } from "./client.ts";
import { databaseUrl } from "./env.ts";
import { runMigrations } from "./migrate.ts";

/**
 * A throwaway database for one test file: created, migrated with this branch's migrations, dropped on cleanup.
 * Tests never touch the dev database rows. Returns null when Postgres is unreachable so callers can skip.
 */
export async function createTestDatabase(): Promise<{ db: Db; url: string; drop: () => Promise<void> } | null> {
  const adminUrl = databaseUrl();
  const name = `studio_test_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
  const admin = postgres(adminUrl, { max: 1, onnotice: () => {}, connect_timeout: 3 });
  try {
    await admin.unsafe(`CREATE DATABASE "${name}"`);
  } catch (error) {
    await admin.end({ timeout: 1 });
    if (process.env.STUDIO_REQUIRE_DB === "1") throw error;
    return null;
  }
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  await runMigrations(url.toString());
  const handle = createDb(url.toString(), { max: 4 });
  return {
    db: handle.db,
    url: url.toString(),
    drop: async () => {
      await handle.close();
      await admin.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      await admin.end({ timeout: 1 });
    },
  };
}
