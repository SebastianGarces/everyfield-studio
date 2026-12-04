/**
 * The copy files, read as text. For Bun (the static site build and tests); the web app imports the same files
 * with Vite's `?raw`. To replace the wording, replace `copy/home.md`, `copy/privacy.md` and `copy/terms.md`.
 */
import home from "../copy/home.md" with { type: "text" };
import privacy from "../copy/privacy.md" with { type: "text" };
import terms from "../copy/terms.md" with { type: "text" };
import type { Copy } from "./pages.tsx";

export const copy: Copy = { home, privacy, terms };
