import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

/**
 * Vite only compiles the stylesheet (Tailwind, the redesign's tokens); `prerender.tsx` then writes the HTML pages
 * around it. The site has no client JavaScript.
 */
export default defineConfig({
  plugins: [tailwindcss()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    manifest: true,
    rollupOptions: { input: { site: "src/styles.css" } },
  },
});
