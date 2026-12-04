import { Resvg } from "@resvg/resvg-js";
import { captionFont } from "../clips/captions.ts";
import { run } from "../media/ffmpeg.ts";
import type { MediaStorage } from "../media/storage.ts";

/** Apple wants square JPEG or PNG artwork, 1400–3000 px, RGB. Spotify reads the same tag. */
export const COVER_SIZE = 3000;

/** Keyed by the name it shows too, so renaming the church makes a new cover instead of serving the old name. */
export const coverKey = (church: { id: string; name: string }) =>
  `churches/${church.id}/podcast/cover-${new Bun.CryptoHasher("sha256").update(church.name).digest("hex").slice(0, 12)}.jpg`;

const escapeSvg = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Split a name into at most 3 lines of about 14 characters for the cover. */
export function coverLines(name: string): string[] {
  const words = name.trim().split(/\s+/);
  const lines: string[] = [];
  for (const w of words) {
    const last = lines.at(-1);
    if (last && (last + " " + w).length <= 14) lines[lines.length - 1] = `${last} ${w}`;
    else lines.push(w);
  }
  return lines.length > 3 ? [...lines.slice(0, 2), lines.slice(2).join(" ")] : lines;
}

/**
 * A plain cover (the church name on a dark field) so the feed is valid before the church uploads its own.
 * Made once and kept; returns its storage key.
 */
export async function ensureCover(storage: MediaStorage, church: { id: string; name: string }, signal?: AbortSignal): Promise<string> {
  const key = coverKey(church);
  if (await storage.exists(key)) return key;
  const lines = coverLines(church.name);
  const size = 300;
  const top = COVER_SIZE / 2 - ((lines.length - 1) * size * 1.1) / 2 + size * 0.35 - 150;
  const text = lines
    .map((l, i) => `<text x="${COVER_SIZE / 2}" y="${(top + i * size * 1.1).toFixed(0)}" text-anchor="middle" font-family="Cover" font-weight="700" font-size="${size}" fill="#ffffff">${escapeSvg(l)}</text>`)
    .join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${COVER_SIZE}" height="${COVER_SIZE}">
<rect width="100%" height="100%" fill="#1d2433"/>
${text}
<text x="${COVER_SIZE / 2}" y="${(top + lines.length * size * 1.1 + 120).toFixed(0)}" text-anchor="middle" font-family="Cover" font-size="150" fill="#9fb3d9">SERMONS</text>
</svg>`;
  const png = new Resvg(svg, { font: { fontFiles: [await captionFont()], loadSystemFonts: false, defaultFontFamily: "Cover" } }).render().asPng();
  const pngPath = await storage.prepareWrite(`${key}.png`);
  await Bun.write(pngPath, png);
  try {
    // JPEG: RGB with no alpha channel, and far smaller than a 3000 px PNG.
    await run("ffmpeg", ["-y", "-i", pngPath, "-q:v", "3", "-pix_fmt", "yuvj444p", storage.pathFor(key)], { signal });
  } finally {
    await storage.remove(`${key}.png`);
  }
  return key;
}
