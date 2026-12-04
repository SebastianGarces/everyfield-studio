import type { ReactNode } from "react";
import { type Block, type Inline, isDraft, parseBlocks, sections } from "./markdown.ts";

/**
 * The public pages (home, privacy policy, terms), rendered from the copy files in `../copy/*.md`. Both the static
 * site for studio.everyfield.app (`apps/site`) and the editor's own /privacy and /terms routes (`apps/web`) render
 * these components, so there is one copy source and one look.
 *
 * Links are plain anchors: the static site has no router, and the editor's public routes are full-page loads.
 */

export const PRIVACY_PATH = "/privacy";
export const TERMS_PATH = "/terms";

export interface Copy {
  home: string;
  privacy: string;
  terms: string;
}

/**
 * A short fingerprint of the privacy policy and terms. The editor stores it when someone agrees, so any change to
 * either text asks again; there is no version number to forget to bump.
 */
export function agreementVersion(copy: Pick<Copy, "privacy" | "terms">): string {
  let h = 0x811c9dc5;
  for (const ch of `${copy.privacy}\u0000${copy.terms}`) {
    h ^= ch.codePointAt(0)!;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}

// ── Brand ──

/** The Everyfield Studio mark: the ember gradient tile from the app shell. */
export function Mark({ className = "size-7 rounded-lg" }: { className?: string }) {
  return <span aria-hidden className={`grain bg-ember inline-block shrink-0 overflow-hidden ${className}`} />;
}

export function Wordmark({ href = "/", size = "md" }: { href?: string; size?: "md" | "lg" }) {
  return (
    <a href={href} className="inline-flex items-center gap-2.5 rounded-lg">
      <Mark className={size === "lg" ? "size-9 rounded-xl" : "size-7 rounded-lg"} />
      <span className={`font-semibold tracking-tight ${size === "lg" ? "text-lg" : "text-[15px]"}`}>Everyfield Studio</span>
    </a>
  );
}

// ── Markdown → React ──

const LINK = "font-medium text-ink underline decoration-white/30 underline-offset-[3px] transition-colors duration-150 hover:decoration-brand";

function Inlines({ items }: { items: Inline[] }) {
  return (
    <>
      {items.map((i, n) => {
        switch (i.kind) {
          case "text":
            return i.text;
          case "bold":
            return (
              <strong key={n} className="font-semibold text-ink">
                <Inlines items={i.children} />
              </strong>
            );
          case "link": {
            const external = /^https?:/.test(i.href);
            return (
              <a key={n} href={i.href} className={`${LINK} break-words`} {...(external ? { rel: "noopener noreferrer" } : {})}>
                <Inlines items={i.children} />
              </a>
            );
          }
          case "placeholder":
            return (
              <mark key={n} data-placeholder className="rounded-md bg-warn/15 px-1 py-px text-[oklch(0.9_0.08_85)] [box-decoration-break:clone]">
                [{i.text}]
              </mark>
            );
        }
      })}
    </>
  );
}

const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

function Blocks({ blocks, variant = "doc" }: { blocks: Block[]; variant?: "doc" | "home" }) {
  return (
    <>
      {blocks.map((b, n) => {
        switch (b.kind) {
          case "heading": {
            if (b.level === 1) return null; // The page renders its own title.
            const Tag = b.level === 2 ? "h2" : "h3";
            const cls =
              b.level === 2
                ? variant === "home"
                  ? "text-xl font-semibold tracking-tight text-balance"
                  : "mt-12 scroll-mt-8 text-xl font-semibold tracking-tight text-balance first:mt-0"
                : "mt-8 text-base font-semibold";
            return (
              <Tag key={n} id={slug(b.text)} className={cls}>
                <Inlines items={b.children} />
              </Tag>
            );
          }
          case "paragraph":
            return (
              <p key={n} className="mt-4 text-pretty text-muted first:mt-0">
                <Inlines items={b.children} />
              </p>
            );
          case "list": {
            const Tag = b.ordered ? "ol" : "ul";
            return (
              <Tag key={n} className={`mt-4 space-y-2 pl-5 text-muted marker:text-faint ${b.ordered ? "list-decimal" : "list-disc"}`}>
                {b.items.map((item, k) => (
                  <li key={k} className="pl-1 text-pretty">
                    <Inlines items={item} />
                  </li>
                ))}
              </Tag>
            );
          }
          case "rule":
            return <hr key={n} className="my-10 border-line" />;
        }
      })}
    </>
  );
}

// ── Layout ──

function DraftNote() {
  return (
    <p role="note" className="note-warn mb-8" data-testid="draft-note">
      <strong className="font-semibold">Draft wording.</strong> This text is not final and has not been approved. Highlighted parts are open
      questions that the final copy will answer.
    </p>
  );
}

export function PublicFooter() {
  return (
    <footer className="border-t border-line">
      <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-x-6 gap-y-3 px-4 py-8 text-sm text-faint sm:px-8">
        <span>© 2026 Everyfield LLC</span>
        <nav aria-label="Legal" className="flex gap-5">
          <a href={PRIVACY_PATH} className="text-muted transition-colors duration-150 hover:text-ink">
            Privacy Policy
          </a>
          <a href={TERMS_PATH} className="text-muted transition-colors duration-150 hover:text-ink">
            Terms
          </a>
        </nav>
      </div>
    </footer>
  );
}

/** Header, page and footer for a public page. `aside` sits on the right of the header (a sign-in button, later). */
export function PublicShell({ children, homeHref = "/", aside }: { children: ReactNode; homeHref?: string; aside?: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col bg-canvas text-ink">
      <header className="mx-auto flex w-full max-w-5xl items-center justify-between gap-4 px-4 py-5 sm:px-8">
        <Wordmark href={homeHref} />
        {aside}
      </header>
      <main className="flex-1">{children}</main>
      <PublicFooter />
    </div>
  );
}

// ── Pages ──

export function LegalPage({ markdown }: { markdown: string }) {
  const blocks = parseBlocks(markdown);
  const title = blocks.find((b) => b.kind === "heading" && b.level === 1);
  return (
    <article className="mx-auto max-w-2xl px-4 pt-6 pb-20 leading-relaxed sm:px-8 sm:pt-10">
      {isDraft(markdown) && <DraftNote />}
      <h1 className="text-3xl font-semibold tracking-tight text-balance sm:text-4xl">{title?.kind === "heading" ? title.text : "Everyfield Studio"}</h1>
      <div className="mt-6">
        <Blocks blocks={blocks} />
      </div>
    </article>
  );
}

/**
 * The home page: the copy's first section is the hero, each `---` section after it a panel. A section that only
 * holds the layout note for the footer is skipped: the footer is part of the shell.
 */
export function HomePage({ markdown }: { markdown: string }) {
  const parts = sections(parseBlocks(markdown)).filter((s) => !(s[0]?.kind === "paragraph" && /^Footer\b/.test(s[0].text)));
  const [hero = [], ...rest] = parts;
  const tagline = hero.find((b) => b.kind === "heading" && b.level === 2);
  const heroBody = hero.filter((b) => b !== tagline && !(b.kind === "heading" && b.level === 1));
  return (
    <div className="mx-auto max-w-5xl px-4 pb-20 sm:px-8">
      {isDraft(markdown) && (
        <div className="mx-auto max-w-2xl pt-2">
          <DraftNote />
        </div>
      )}
      <section className="grain grain-soft relative overflow-hidden rounded-3xl bg-surface px-6 py-12 ring-1 ring-line ring-inset sm:px-12 sm:py-20">
        <div className="aurora motion-safe:animate-drift" />
        <div className="relative max-w-2xl">
          <p className="text-xs font-medium tracking-[0.14em] text-ink/70 uppercase">Everyfield Studio</p>
          <h1 className="mt-3 text-4xl font-semibold tracking-tight text-balance sm:text-5xl">
            {tagline?.kind === "heading" ? <Inlines items={tagline.children} /> : "Everyfield Studio"}
          </h1>
          <div className="mt-5 text-base text-ink/80 sm:text-lg [&_p]:text-ink/80">
            <Blocks blocks={heroBody} variant="home" />
          </div>
        </div>
      </section>
      <div className="mt-6 grid gap-6">
        {rest.map((s, n) => (
          <section key={n} className="panel px-6 py-8 leading-relaxed sm:px-10 sm:py-10">
            <div className="max-w-2xl [&>h2+*]:mt-4">
              <Blocks blocks={s} variant="home" />
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
