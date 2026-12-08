import { afterAll, expect, test } from "bun:test";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ZipTooLargeError, zipStream } from "./zip.ts";

const dir = await mkdtemp(join(tmpdir(), "studio-zip-"));
afterAll(() => rm(dir, { recursive: true, force: true }));
const file = async (name: string, bytes: number, fill = 1) => {
  const path = join(dir, name);
  await writeFile(path, new Uint8Array(bytes).fill(fill));
  return path;
};
const drain = (stream: ReadableStream<Uint8Array>) => new Response(stream).arrayBuffer();

test("AC:SHARE-PACK-3 a clip re-rendered between the CRC read and the send errors the download instead of sending a broken zip", async () => {
  const path = await file("changed.mp4", 300_000);
  const zip = await zipStream([{ name: "p/01 - a.mp4", path }]);
  await writeFile(path, new Uint8Array(300_000).fill(2)); // same size, new bytes
  await expect(drain(zip.stream)).rejects.toThrow("01 - a.mp4 changed while it was being zipped");

  const longer = await file("grew.mp4", 1000);
  const grew = await zipStream([{ name: "p/02 - b.mp4", path: longer }]);
  await writeFile(longer, new Uint8Array(2000).fill(1)); // the same bytes, then more
  await expect(drain(grew.stream)).rejects.toThrow("changed while it was being zipped");
});

test("AC:SHARE-PACK-3 a clip removed between the CRC read and the send errors the download", async () => {
  const path = await file("gone.mp4", 1000);
  const zip = await zipStream([{ name: "p/01 - a.mp4", path }]);
  await rm(path);
  await expect(drain(zip.stream)).rejects.toThrow();
});

test("AC:SHARE-PACK-3 a pack over the limit fails at once, from file sizes alone, before any file is read", async () => {
  const a = await file("a.mp4", 600);
  const b = await file("b.mp4", 600);
  await chmod(b, 0o000); // unreadable: reading it would fail with EACCES, not "too big"
  try {
    await expect(zipStream([{ name: "a", path: a }, { name: "b", path: b }], { maxBytes: 1000 })).rejects.toBeInstanceOf(ZipTooLargeError);
  } finally {
    await chmod(b, 0o644);
  }
  // Under the limit, the stated size is the real one.
  const ok = await zipStream([{ name: "a", path: a }, { name: "g.txt", text: "hi" }], { maxBytes: 2000 });
  expect((await drain(ok.stream)).byteLength).toBe(ok.size);
});
