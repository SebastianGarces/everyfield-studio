/**
 * What the pastor takes to Spotify for Creators by hand (the hosted feed waits): the finished edit as a file, and the
 * episode's title and show notes to paste.
 */

/** A file name for a sermon download: "take-god-seriously-2026-12-06.mp4". Letters, digits, dots and dashes only. */
export function downloadName(title: string, preachedOn: string | null, ext: "mp4" | "mp3"): string {
  const base = title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "") // "é" → "e", not a dash
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 80)
    .replace(/-$/, "");
  return `${[base || "sermon", preachedOn].filter(Boolean).join("-")}.${ext}`;
}

/**
 * Show notes from the YouTube description: the same text without the YouTube-only "Chapters" block (its timestamps
 * are YouTube's chapter markers, and a podcast player shows them as plain text).
 */
export function showNotesFrom(description: string): string {
  return description
    .split(/\n{2,}/)
    .filter((p) => !/^chapters\s*\n\s*\d{1,2}:\d{2}/i.test(p.trim()))
    .join("\n\n")
    .trim();
}
