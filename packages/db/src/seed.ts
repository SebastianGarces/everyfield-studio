import { eq } from "drizzle-orm";
import { createDb } from "./client.ts";
import { churches, churchSettings } from "./schema.ts";

/**
 * Idempotent demo seed: one synthetic church and its settings. Sermons come from real uploads through the
 * app, so the seed adds none (a sermon row without media would have nothing to play or edit).
 */
const { db, close } = createDb();
try {
  const slug = "demo-community-church";
  let [church] = await db.select().from(churches).where(eq(churches.slug, slug));
  if (!church) {
    [church] = await db.insert(churches).values({ name: "Demo Community Church", slug }).returning();
  }
  if (!church) throw new Error("seed: church insert returned no row");

  await db
    .insert(churchSettings)
    .values({
      churchId: church.id,
      podcastTitle: "Demo Community Church Sermons",
      podcastDescription: "Weekly sermons from Demo Community Church.",
      podcastAuthor: "Demo Community Church",
    })
    .onConflictDoNothing();

  console.log(`seeded church ${church.slug} (${church.id})`);
} finally {
  await close();
}
