// Bun has no mkdir or rename of its own (checked on 1.4.5, the latest); its node:fs is native. Everything else uses Bun.file.
import { mkdir, rename, rm } from "node:fs/promises";
import { dirname, join, normalize, sep } from "node:path";

/**
 * Local filesystem media storage for the MVP. Keys are relative paths like
 * `churches/<churchId>/sermons/<sermonId>/master-r1.mp4`. Swap for object storage later behind the same interface.
 */
export interface MediaStorage {
  pathFor(key: string): string;
  /** Path for a file a tool (e.g. ffmpeg) is about to write: creates its parent folders. */
  prepareWrite(key: string): Promise<string>;
  /**
   * Write a file. A stream is piped to disk with backpressure (a multi-GB upload never sits in memory) into a
   * temporary file that is renamed into place only when complete, so a dropped upload leaves no partial file
   * at `key` and a retried write simply replaces it.
   */
  write(key: string, data: ReadableStream<Uint8Array> | Blob | Uint8Array | string): Promise<{ bytes: number }>;
  exists(key: string): Promise<boolean>;
  remove(key: string): Promise<void>;
  /** Delete a folder and everything in it (`churches/<id>`, `uploads/<id>`). Already gone is fine. Never the root. */
  removeTree(prefix: string): Promise<void>;
  /** Move a finished file into place (same filesystem: atomic). */
  move(fromKey: string, toKey: string): Promise<void>;
  file(key: string): Bun.BunFile;
  publicUrl(key: string): string;
}

/** The folder holding everything made from one sermon (master, audio, transcript, clips, thumbnails, work files). */
export function sermonDir(churchId: string, sermonId: string): string {
  return `churches/${churchId}/sermons/${sermonId}`;
}

export function churchDir(churchId: string): string {
  return `churches/${churchId}`;
}

/** `uploads/<id>` for a key inside an upload's folder (`uploads/<id>/original.mp4`); null for any other key. */
export function uploadDirOf(key: string): string | null {
  const m = /^uploads\/([0-9a-f-]{36})\//i.exec(key);
  return m ? `uploads/${m[1]}` : null;
}

export function sermonKey(churchId: string, sermonId: string, name: string): string {
  return `${sermonDir(churchId, sermonId)}/${name}`;
}

/** Staged uploads live here for good: a sermon points at its raw upload's key, files are never moved. */
export function uploadKey(uploadId: string, ext: string): string {
  return `uploads/${uploadId}/original.${ext}`;
}

export function createLocalStorage(root: string, publicBaseUrl: string): MediaStorage {
  const base = normalize(root);
  const pathFor = (key: string) => {
    const full = normalize(join(base, key));
    if (!full.startsWith(base + sep)) throw new Error(`storage key escapes media root: ${key}`);
    return full;
  };
  const prepareWrite = async (key: string) => {
    const path = pathFor(key);
    await mkdir(dirname(path), { recursive: true });
    return path;
  };
  return {
    pathFor,
    prepareWrite,
    async write(key, data) {
      const path = await prepareWrite(key);
      const tmp = `${path}.part-${crypto.randomUUID()}`;
      try {
        let bytes: number;
        if (data instanceof ReadableStream) {
          // FileSink flushes to disk every 4 MB, so memory stays flat however big the upload is.
          const sink = Bun.file(tmp).writer({ highWaterMark: 4 * 1024 * 1024 });
          bytes = 0;
          try {
            for await (const chunk of data) {
              bytes += chunk.byteLength;
              sink.write(chunk);
            }
          } finally {
            await sink.end();
          }
        } else {
          bytes = await Bun.write(tmp, data);
        }
        await rename(tmp, path);
        return { bytes };
      } catch (err) {
        await removeFile(tmp);
        throw err;
      }
    },
    // A fresh BunFile each time: a BunFile caches what it learned about the file.
    exists: (key) => Bun.file(pathFor(key)).exists(), // false for directories
    remove: (key) => removeFile(pathFor(key)),
    removeTree: (prefix) => rm(pathFor(prefix), { recursive: true, force: true }),
    move: async (fromKey, toKey) => rename(pathFor(fromKey), await prepareWrite(toKey)),
    file: (key) => Bun.file(pathFor(key)),
    publicUrl: (key) => `${publicBaseUrl}/media/${key.split("/").map(encodeURIComponent).join("/")}`,
  };
}

async function removeFile(path: string): Promise<void> {
  try {
    await Bun.file(path).delete();
  } catch (err) {
    if ((err as { code?: string }).code !== "ENOENT") throw err;
  }
}
