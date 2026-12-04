import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { databaseUrl } from "./env.ts";
import * as schema from "./schema.ts";

export function createDb(url: string = databaseUrl(), options: { max?: number } = {}) {
  const client = postgres(url, { max: options.max ?? 10, onnotice: () => {} });
  const db = drizzle(client, { schema });
  return { db, client, close: () => client.end({ timeout: 5 }) };
}

export type Db = ReturnType<typeof createDb>["db"];

/** A transaction handle; anything that only inserts/selects can take `Db | DbTx`. */
export type DbTx = Parameters<Parameters<Db["transaction"]>[0]>[0];
