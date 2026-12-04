/**
 * Serve a media file with HTTP Range support so browsers can seek in a long video without downloading it.
 * Handles `bytes=a-b`, `bytes=a-` and suffix `bytes=-n`; anything else (multi-range, garbage) gets the whole
 * file, which RFC 9110 allows. An unsatisfiable range gets 416.
 */
export type ByteRange = { start: number; end: number }; // inclusive

export function parseRange(header: string | null, size: number): ByteRange | "unsatisfiable" | null {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m) return null;
  const [, a, b] = m;
  if (a === "" && b === "") return null;
  if (a === "") {
    const suffix = Number(b);
    if (suffix === 0) return "unsatisfiable";
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(a);
  const end = b === "" ? size - 1 : Math.min(Number(b), size - 1);
  if (start >= size || end < start) return "unsatisfiable";
  return { start, end };
}

const TYPES: Record<string, string> = {
  mp4: "video/mp4",
  m4v: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  mkv: "video/x-matroska",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  json: "application/json",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
};

export function serveFile(file: Bun.BunFile, req: Request, extraHeaders: Record<string, string> = {}): Response {
  const size = file.size;
  const ext = (file.name ?? "").split(".").at(-1)?.toLowerCase() ?? "";
  const headers: Record<string, string> = {
    "accept-ranges": "bytes",
    "content-type": TYPES[ext] ?? "application/octet-stream",
    ...extraHeaders,
  };
  const range = parseRange(req.headers.get("range"), size);
  if (range === "unsatisfiable") {
    return new Response(null, { status: 416, headers: { ...headers, "content-range": `bytes */${size}` } });
  }
  const head = req.method === "HEAD";
  if (!range) {
    return new Response(head ? null : file, { status: 200, headers: { ...headers, "content-length": String(size) } });
  }
  const length = range.end - range.start + 1;
  return new Response(head ? null : file.slice(range.start, range.end + 1), {
    status: 206,
    headers: { ...headers, "content-length": String(length), "content-range": `bytes ${range.start}-${range.end}/${size}` },
  });
}
