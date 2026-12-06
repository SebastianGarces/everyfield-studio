/**
 * Writes the static site for studio.everyfield.app into dist/: `/`, `/privacy`, `/terms`, a 404 page, and the
 * YouTube sign-in return page. Run after `vite build` (it links the stylesheet Vite emitted). No API, no database.
 */
import { copy } from "@studio/public-pages/copy";
import { type Copy, HomePage, LegalPage, PublicShell } from "@studio/public-pages";
import { rm } from "node:fs/promises";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

export const SITE_ORIGIN = "https://studio.everyfield.app";

const FONTS = "https://fonts.googleapis.com/css2?family=Inter:opsz,wght@14..32,400..700&display=swap";

function Document({ title, description, path, cssHref, children }: { title: string; description: string; path: string; cssHref: string; children: ReactNode }) {
  return (
    <html lang="en" className="dark">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{title}</title>
        <meta name="description" content={description} />
        <meta name="theme-color" content="#101012" />
        <link rel="canonical" href={`${SITE_ORIGIN}${path === "/" ? "" : path}`} />
        <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link rel="stylesheet" href={FONTS} />
        <link rel="stylesheet" href={cssHref} />
      </head>
      <body>{children}</body>
    </html>
  );
}

const page = (node: ReactNode) => `<!doctype html>${renderToStaticMarkup(node)}`;

/**
 * Google sends the browser back here after Connect YouTube (the production redirect URI). The editor runs on the
 * church's own computer, so this page only hands the code and state on to it, in the same browser. The editor's
 * API then trades the code for tokens, naming this page's address as the redirect URI, as Google requires.
 */
function callbackPage(editorOrigin: string): string {
  const target = `${editorOrigin.replace(/\/$/, "")}/api/youtube/callback`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta name="robots" content="noindex"><title>Connecting YouTube… · Everyfield Studio</title><script>location.replace(${JSON.stringify(target)} + location.search);</script></head><body style="background:#101012;color:#f7f4ef;font:16px system-ui;padding:2rem"><p>Returning to Everyfield Studio… If nothing happens, make sure Studio is running on this computer, then <a style="color:inherit" id="go" href="${target}">continue</a>.</p><script>document.getElementById("go").href += location.search;</script></body></html>`;
}

export interface SiteOptions {
  cssHref: string;
  /** Where the editor runs, for the YouTube return page. */
  editorOrigin?: string;
  copy?: Copy;
}

/** Every file of the site, by its path in dist/ (Vercel's cleanUrls serves `privacy.html` at `/privacy`). */
export function renderSite({ cssHref, editorOrigin = "http://localhost:3000", copy: c = copy }: SiteOptions): Record<string, string> {
  const doc = (path: string, title: string, description: string, body: ReactNode) =>
    page(
      <Document title={title} description={description} path={path} cssHref={cssHref}>
        <PublicShell>{body}</PublicShell>
      </Document>,
    );
  return {
    "index.html": doc(
      "/",
      "Everyfield Studio: Sunday's sermon, edited and ready to share",
      "Everyfield Studio turns a church's Sunday recording into a finished sermon and short clips, and helps publish them to YouTube and podcast apps.",
      <HomePage markdown={c.home} />,
    ),
    "privacy.html": doc("/privacy", "Privacy Policy · Everyfield Studio", "How Everyfield Studio handles your information, including YouTube and Google data.", <LegalPage markdown={c.privacy} />),
    "terms.html": doc("/terms", "Terms of Service · Everyfield Studio", "The terms for using Everyfield Studio.", <LegalPage markdown={c.terms} />),
    "404.html": doc(
      "/404",
      "Page not found · Everyfield Studio",
      "Page not found.",
      <div className="mx-auto max-w-2xl px-4 py-24 text-center sm:px-8">
        <h1 className="text-2xl font-semibold tracking-tight">Page not found</h1>
        <p className="mt-3 text-muted">
          <a href="/" className="font-medium text-ink underline underline-offset-[3px]">
            Go to the home page
          </a>
        </p>
      </div>,
    ),
    "youtube/callback.html": callbackPage(editorOrigin),
  };
}

/**
 * Why these pages can't go live: copy that is still a draft (#18). Checked on the rendered pages, so it catches what a
 * visitor would see: an open question (`[CONFIRM: …]`, or any other highlighted `[placeholder]`) or the "Draft
 * wording" note a `<!-- DRAFT` header turns on. Empty when the copy is final.
 */
export function draftProblems(files: Record<string, string>): string[] {
  const problems: string[] = [];
  for (const [path, html] of Object.entries(files)) {
    if (html.includes("[CONFIRM:")) problems.push(`${path}: an open question ([CONFIRM: …]) is still in the copy`);
    else if (html.includes("data-placeholder")) problems.push(`${path}: a [placeholder] is still in the copy`);
    if (html.includes('data-testid="draft-note"')) problems.push(`${path}: the copy is marked DRAFT (the "Draft wording" note shows)`);
  }
  return problems;
}

/** Render the site into `dist` (after `vite build`). Refuses, writing nothing, while any copy is a draft. */
export async function buildSite(dist: URL, options: { editorOrigin?: string; copy?: Copy } = {}): Promise<string[]> {
  const manifest = (await Bun.file(new URL(".vite/manifest.json", dist)).json()) as Record<string, { file: string }>;
  const css = manifest["src/styles.css"]?.file;
  if (!css) throw new Error("dist/.vite/manifest.json has no src/styles.css: run `vite build` first");
  const files = renderSite({ cssHref: `/${css}`, ...options });
  const problems = draftProblems(files);
  if (problems.length) {
    throw new Error(`The public pages still have draft copy; finish packages/public-pages/copy/*.md before building the site:\n- ${problems.join("\n- ")}`);
  }
  for (const [path, html] of Object.entries(files)) await Bun.write(new URL(path, dist), html);
  // Vite's manifest is a build detail, not part of the site.
  await rm(new URL(".vite", dist), { recursive: true, force: true });
  return Object.keys(files);
}

if (import.meta.main) {
  const written = await buildSite(new URL("./dist/", import.meta.url), { editorOrigin: process.env.STUDIO_EDITOR_ORIGIN || undefined });
  console.log(`site: wrote ${written.join(", ")} to dist/`);
}
