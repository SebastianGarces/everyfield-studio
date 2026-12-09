import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const api = (process.env.API_URL ?? "http://localhost:3001").replace(/\/$/, "");

export default defineConfig({
  // The caption fonts (packages/captions/public/fonts), served at /fonts/* exactly as the render's Remotion bundle
  // serves them, so the style preview's `staticFile("fonts/…")` finds the same files.
  publicDir: fileURLToPath(new URL("../../packages/captions/public", import.meta.url)),
  server: {
    port: Number(process.env.WEB_PORT ?? 3000),
    // Same origin for the browser: uploads stream through with real progress, video Range requests pass through.
    proxy: { "/api": { target: api, timeout: 0, proxyTimeout: 0 }, "/media": { target: api } },
  },
  plugins: [
    tailwindcss(),
    tanstackStart(), // must come before react()
    viteReact(),
  ],
});
