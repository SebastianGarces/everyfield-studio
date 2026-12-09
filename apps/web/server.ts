/**
 * Production server for the TanStack Start build: serves hashed client assets from dist/client, proxies
 * `/api/*` and `/media/*` to the Bun API (streaming both ways, so uploads and video seeking work), and hands
 * everything else (SSR pages, server functions) to the Start fetch handler in dist/server.
 * Run `bun run build` first.
 */
import { join, normalize, sep } from "node:path";

const clientDir = join(import.meta.dir, "dist", "client");
const apiUrl = (process.env.API_URL ?? "http://localhost:3001").replace(/\/$/, "");
const { default: start } = (await import(join(import.meta.dir, "dist", "server", "server.js"))) as {
  default: { fetch: (req: Request) => Response | Promise<Response> };
};

async function proxy(req: Request, url: URL): Promise<Response> {
  const headers = new Headers(req.headers);
  headers.delete("host");
  const res = await fetch(`${apiUrl}${url.pathname}${url.search}`, {
    method: req.method,
    headers,
    body: req.method === "GET" || req.method === "HEAD" ? undefined : req.body,
    // @ts-expect-error Bun streams a request body with duplex "half"
    duplex: "half",
    decompress: false,
    redirect: "manual",
  });
  return new Response(res.body, { status: res.status, headers: res.headers });
}

const server = Bun.serve({
  // Local only: this server proxies the whole API, which has no sign-in. Podcast apps use the API's public listener.
  hostname: process.env.WEB_HOST || "127.0.0.1",
  port: Number(process.env.WEB_PORT ?? 3000),
  maxRequestBodySize: 20 * 1024 ** 3,
  idleTimeout: 0,
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/media/")) return proxy(req, url);
    // Hashed build assets, and the caption fonts the style preview loads (copied from packages/captions/public).
    if (req.method === "GET" && (url.pathname.startsWith("/assets/") || url.pathname.startsWith("/fonts/"))) {
      const path = normalize(join(clientDir, decodeURIComponent(url.pathname)));
      const file = Bun.file(path);
      if (path.startsWith(clientDir + sep) && (await file.exists())) {
        const immutable = url.pathname.startsWith("/assets/");
        return new Response(file, { headers: { "cache-control": immutable ? "public, max-age=31536000, immutable" : "public, max-age=86400" } });
      }
    }
    return start.fetch(req);
  },
});
console.log(`studio web listening on ${server.url}`);
