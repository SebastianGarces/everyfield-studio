import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const api = (process.env.API_URL ?? "http://localhost:3001").replace(/\/$/, "");

export default defineConfig({
  server: {
    port: Number(process.env.WEB_PORT ?? 3000),
    // Same origin for the browser: uploads stream through with real progress, video Range requests pass through.
    proxy: { "/api": { target: api, timeout: 0, proxyTimeout: 0 }, "/media": { target: api }, "/podcast": { target: api } },
  },
  plugins: [
    tailwindcss(),
    tanstackStart(), // must come before react()
    viteReact(),
  ],
});
