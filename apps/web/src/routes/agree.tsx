import { Mark, PRIVACY_PATH, TERMS_PATH } from "@studio/public-pages";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { useId, useState } from "react";
import { agreementCookie, safeNext } from "../lib/agreement";
import { AGREEMENT_VERSION, readAgreement } from "../lib/copy";

/** The step before anyone uses Studio: agree to the privacy policy and terms (spec: Google OAuth production, A3). */
export const Route = createFileRoute("/agree")({
  validateSearch: (search: Record<string, unknown>): { next?: string } => (typeof search.next === "string" ? { next: search.next } : {}),
  head: () => ({ meta: [{ title: "Before you start · Everyfield Studio" }] }),
  loader: () => ({ previous: readAgreement() ?? null }),
  component: AgreePage,
});

const LINK = "font-medium text-ink underline decoration-white/30 underline-offset-[3px] transition-colors duration-150 hover:decoration-brand";

function AgreePage() {
  const { next } = Route.useSearch();
  const { previous } = Route.useLoaderData();
  const router = useRouter();
  const [checked, setChecked] = useState(false);
  const id = useId();
  const changed = previous != null && previous !== AGREEMENT_VERSION;

  const agree = (e: React.FormEvent) => {
    e.preventDefault();
    if (!checked) return;
    document.cookie = agreementCookie(AGREEMENT_VERSION);
    void router.navigate({ href: safeNext(next), replace: true });
  };

  return (
    <div className="mx-auto max-w-lg px-4 pt-6 pb-20 sm:pt-14">
      <form onSubmit={agree} className="grain grain-soft relative overflow-hidden rounded-3xl bg-surface px-6 py-8 ring-1 ring-line ring-inset sm:px-10 sm:py-10" data-testid="agreement">
        <div className="aurora opacity-60" />
        <div className="relative">
          <Mark className="size-10 rounded-xl" />
          <h1 className="mt-5 text-2xl font-semibold tracking-tight text-balance">{changed ? "Our privacy policy or terms changed" : "Before you start"}</h1>
          <p className="mt-2 text-pretty text-muted">
            {changed
              ? "Please read the new version and agree to keep using Everyfield Studio."
              : "Everyfield Studio edits your church's recordings and, if you connect YouTube, posts to your channel when you ask it to. Please read how we handle your information."}
          </p>
          <ul className="mt-5 space-y-1.5 text-sm">
            <li>
              <a href={PRIVACY_PATH} className={LINK}>
                Privacy Policy
              </a>
            </li>
            <li>
              <a href={TERMS_PATH} className={LINK}>
                Terms of Service
              </a>
            </li>
          </ul>
          <div className="mt-6 flex items-start gap-3 rounded-xl bg-white/[0.04] px-3.5 py-3 ring-1 ring-line ring-inset">
            <input
              id={id}
              type="checkbox"
              checked={checked}
              onChange={(e) => setChecked(e.target.checked)}
              className="mt-0.5 size-4 shrink-0 accent-[var(--color-brand)]"
              data-testid="agree-checkbox"
            />
            <label htmlFor={id} className="text-sm text-pretty">
              I have read and agree to the Privacy Policy and the Terms of Service.
            </label>
          </div>
          <button type="submit" disabled={!checked} className="btn-primary mt-6 w-full py-2.5" data-testid="agree-continue">
            Agree and continue
          </button>
        </div>
      </form>
    </div>
  );
}
