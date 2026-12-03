import { mkdir, stat } from "node:fs/promises";
import { dirname, join, normalize, sep } from "node:path";

/**
 * Local filesystem media storage for the MVP. Keys are relative paths like
 * `churches/<churchId>/sermons/<sermonId>/raw.mp4`. Swap for object storage later behind the same interface.
 */
export interface MediaStorage {
  pathFor(key: string): string;
  /** Path for a file a tool (e.g. ffmpeg) is about to write: creates its parent folders. */
  prepareWrite(key: string): Promise<string>;
  write(key: string, data: ReadableStream<Uint8Array> | Blob | Uint8Array): Promise<{ bytes: number }>;
  exists(key: string): Promise<boolean>;
  file(key: string): Bun.BunFile;
  publicUrl(key: string): string;
}

export function sermonKey(churchId: string, sermonId: string, name: string): string {
  return `churches/${churchId}/sermons/${sermonId}/${name}`;
}

export function createLocalStorage(root: string, publicBaseUrl: string): MediaStorage {
  const pathFor = (key: string) => {
    const full = normalize(join(root, key));
    if (!full.startsWith(normalize(root) + sep)) throw new Error(`storage key escapes media root: ${key}`);
    return full;
  };
  return {
    pathFor,
    async prepareWrite(key) {
      const path = pathFor(key);
      await mkdir(dirname(path), { recursive: true });
      return path;
    },
    async write(key, data) {
      const path = await this.prepareWrite(key);
      const bytes = data instanceof ReadableStream ? await Bun.write(path, new Response(data)) : await Bun.write(path, data);
      return { bytes };
    },
    async exists(key) {
      try {
        return (await stat(pathFor(key))).isFile();
      } catch {
        return false;
      }
    },
    file: (key) => Bun.file(pathFor(key)),
    publicUrl: (key) => `${publicBaseUrl}/media/${key.split("/").map(encodeURIComponent).join("/")}`,
  };
}
