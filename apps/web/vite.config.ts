import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  server: { port: Number(process.env.WEB_PORT ?? 3000) },
  plugins: [
    tailwindcss(),
    tanstackStart(), // must come before react()
    viteReact(),
  ],
});
