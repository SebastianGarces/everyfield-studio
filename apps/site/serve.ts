/** Local preview of dist/ with Vercel's cleanUrls rules (`/privacy` → privacy.html). Not used in production. */
import { join, normalize, sep } from "node:path";

const dist = join(import.meta.dir, "dist");
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: Number(process.env.SITE_PORT ?? 3300),
  async fetch(req) {
    const { pathname } = new URL(req.url);
    for (const candidate of [pathname, `${pathname}.html`, join(pathname, "index.html")]) {
      const path = normalize(join(dist, decodeURIComponent(candidate)));
      if (!path.startsWith(dist + sep)) break;
      const file = Bun.file(path);
      if ((await file.exists()) && !path.endsWith(sep)) return new Response(file);
    }
    return new Response(Bun.file(join(dist, "404.html")), { status: 404, headers: { "content-type": "text/html" } });
  },
});
console.log(`site preview on ${server.url}`);
