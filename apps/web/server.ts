/**
 * Production server for the TanStack Start build: serves hashed client assets from dist/client and
 * hands everything else (SSR pages, server functions) to the Start fetch handler in dist/server.
 * Run `bun run build` first.
 */
import { join, normalize, sep } from "node:path";

const clientDir = join(import.meta.dir, "dist", "client");
const { default: start } = (await import(join(import.meta.dir, "dist", "server", "server.js"))) as {
  default: { fetch: (req: Request) => Response | Promise<Response> };
};

const server = Bun.serve({
  port: Number(process.env.WEB_PORT ?? 3000),
  async fetch(req) {
    const { pathname } = new URL(req.url);
    if (req.method === "GET" && pathname.startsWith("/assets/")) {
      const path = normalize(join(clientDir, decodeURIComponent(pathname)));
      const file = Bun.file(path);
      if (path.startsWith(clientDir + sep) && (await file.exists())) {
        return new Response(file, { headers: { "cache-control": "public, max-age=31536000, immutable" } });
      }
    }
    return start.fetch(req);
  },
});
console.log(`studio web listening on ${server.url}`);
