import { crc32 } from "node:zlib";

/**
 * A zip written as a stream, files stored as they are (videos don't shrink when deflated). Sizes are read first (a
 * stat each), so a pack too big for a plain zip fails at once; then each file's CRC is read, one chunk at a time, so
 * every local header carries its sizes and CRC: no data descriptors, which some unzippers handle badly. Nothing is
 * held in memory but one chunk. Plain zip, not ZIP64: the whole archive stays under 4 GiB.
 *
 * The total length is known before the first byte (`size`), but Bun.serve (1.4.5) sends any streamed body chunked
 * and drops a Content-Length set on it, so the route doesn't set one: the browser shows bytes received, not a total.
 */
export type ZipEntry = { name: string; text: string } | { name: string; path: string };

/** Plain zip's offsets and sizes are 32-bit. */
export const ZIP_MAX_BYTES = 0xffff_ffff;

const enc = new TextEncoder();

interface Planned {
  name: Uint8Array;
  size: number;
  crc: number;
  offset: number;
  data: Uint8Array | string;
}

async function fileCrc(path: string): Promise<{ crc: number; size: number }> {
  let crc = 0;
  let size = 0;
  for await (const chunk of Bun.file(path).stream()) {
    crc = crc32(chunk, crc);
    size += chunk.byteLength;
  }
  return { crc, size };
}

/** DOS date and time (local), as zip stores them. */
function dosTime(d: Date): { time: number; date: number } {
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: (Math.max(0, d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

function localHeader(e: Planned, t: { time: number; date: number }): Uint8Array {
  const b = new Uint8Array(30 + e.name.length);
  const v = new DataView(b.buffer);
  v.setUint32(0, 0x04034b50, true);
  v.setUint16(4, 20, true); // version needed: 2.0
  v.setUint16(6, 0x0800, true); // names are UTF-8
  v.setUint16(8, 0, true); // stored
  v.setUint16(10, t.time, true);
  v.setUint16(12, t.date, true);
  v.setUint32(14, e.crc, true);
  v.setUint32(18, e.size, true);
  v.setUint32(22, e.size, true);
  v.setUint16(26, e.name.length, true);
  v.setUint16(28, 0, true);
  b.set(e.name, 30);
  return b;
}

function centralHeader(e: Planned, t: { time: number; date: number }): Uint8Array {
  const b = new Uint8Array(46 + e.name.length);
  const v = new DataView(b.buffer);
  v.setUint32(0, 0x02014b50, true);
  v.setUint16(4, (3 << 8) | 20, true); // made by: Unix, 2.0 (so the permissions below apply)
  v.setUint16(6, 20, true);
  v.setUint16(8, 0x0800, true);
  v.setUint16(10, 0, true);
  v.setUint16(12, t.time, true);
  v.setUint16(14, t.date, true);
  v.setUint32(16, e.crc, true);
  v.setUint32(20, e.size, true);
  v.setUint32(24, e.size, true);
  v.setUint16(28, e.name.length, true);
  // extra, comment, disk start, internal attributes: 0
  v.setUint32(38, (0o100644 << 16) >>> 0, true); // a regular file, rw-r--r--
  v.setUint32(42, e.offset, true);
  b.set(e.name, 46);
  return b;
}

function endRecord(count: number, cdSize: number, cdOffset: number): Uint8Array {
  const b = new Uint8Array(22);
  const v = new DataView(b.buffer);
  v.setUint32(0, 0x06054b50, true);
  v.setUint16(8, count, true);
  v.setUint16(10, count, true);
  v.setUint32(12, cdSize, true);
  v.setUint32(16, cdOffset, true);
  return b;
}

export class ZipTooLargeError extends Error {}

/** Every byte the zip adds around its files: a local header and a central-directory entry each, and the end record. */
function overhead(entries: readonly ZipEntry[]): number {
  return entries.reduce((n, e) => n + 76 + 2 * enc.encode(e.name).length, 22);
}

/**
 * Plan the zip (read each file once for its CRC), then return its length and a stream that writes it. A file that
 * changes between the two reads (a clip re-rendered mid-download) errors the stream rather than send a broken zip.
 */
export async function zipStream(
  entries: readonly ZipEntry[],
  { now = new Date(), maxBytes = ZIP_MAX_BYTES }: { now?: Date; maxBytes?: number } = {},
): Promise<{ size: number; stream: ReadableStream<Uint8Array> }> {
  // Too big: said before any file is read.
  const stated = entries.reduce((n, e) => n + ("text" in e ? enc.encode(e.text).byteLength : Bun.file(e.path).size), overhead(entries));
  if (stated > maxBytes || entries.length > 0xffff) throw new ZipTooLargeError("The clips are too big for one zip.");
  const t = dosTime(now);
  const planned: Planned[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = enc.encode(e.name);
    let p: Planned;
    if ("text" in e) {
      const data = enc.encode(e.text);
      p = { name, size: data.byteLength, crc: crc32(data), offset, data };
    } else {
      const { crc, size } = await fileCrc(e.path);
      p = { name, size, crc, offset, data: e.path };
    }
    planned.push(p);
    offset += 30 + name.length + p.size;
  }
  const cdOffset = offset;
  const cdSize = planned.reduce((n, p) => n + 46 + p.name.length, 0);
  const size = cdOffset + cdSize + 22;
  // A file that grew since the stat.
  if (size > maxBytes) throw new ZipTooLargeError("The clips are too big for one zip.");

  async function* bytes(): AsyncGenerator<Uint8Array> {
    for (const p of planned) {
      yield localHeader(p, t);
      if (typeof p.data !== "string") {
        yield p.data;
        continue;
      }
      let crc = 0;
      let sent = 0;
      for await (const chunk of Bun.file(p.data).stream()) {
        crc = crc32(chunk, crc);
        sent += chunk.byteLength;
        if (sent > p.size) break;
        yield chunk;
      }
      if (sent !== p.size || crc !== p.crc) throw new Error(`${new TextDecoder().decode(p.name)} changed while it was being zipped`);
    }
    for (const p of planned) yield centralHeader(p, t);
    yield endRecord(planned.length, cdSize, cdOffset);
  }
  const it = bytes();
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { value, done } = await it.next();
        if (done) controller.close();
        else controller.enqueue(value);
      } catch (err) {
        controller.error(err);
      }
    },
    async cancel() {
      await it.return(undefined);
    },
  });
  return { size, stream };
}
