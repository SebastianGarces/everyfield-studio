/** The local docker-compose database. Used when DATABASE_URL is not set, so a fresh clone works without a .env. */
export const LOCAL_DATABASE_URL = `postgres://studio:studio@127.0.0.1:${process.env.STUDIO_DB_PORT ?? "54329"}/studio`;

export function databaseUrl(): string {
  return process.env.DATABASE_URL || LOCAL_DATABASE_URL;
}
