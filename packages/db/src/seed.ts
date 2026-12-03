import { eq } from "drizzle-orm";
import { createDb } from "./client.ts";
import { churches, churchSettings, sermons } from "./schema.ts";

/** Idempotent demo seed: one synthetic church with a few sermons. No real people or footage. */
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

  const existing = await db.select({ id: sermons.id }).from(sermons).where(eq(sermons.churchId, church.id));
  if (existing.length === 0) {
    await db.insert(sermons).values([
      { churchId: church.id, title: "Grace That Finds Us", preacher: "Pastor Demo", preachedOn: "2026-11-22", status: "ready", durationSeconds: 2460 },
      { churchId: church.id, title: "Bread for the Journey", preacher: "Pastor Demo", preachedOn: "2026-11-29", status: "processing" },
      { churchId: church.id, title: "Advent: Waiting Well", preacher: "Guest Speaker", preachedOn: "2026-12-06", status: "uploaded" },
    ]);
  }
  console.log(`seeded church ${church.slug} (${church.id})`);
} finally {
  await close();
}
