---
name: policy-writing
description: Use before writing or changing any privacy policy, terms of service, content or publishing terms, or other public legal text for Everyfield Studio, and requirements that say what that text must state. Keeps the text general, in categories, and sends the final wording to the copy owner.
---

# Policy writing

Public legal text stays general. Say what kind of provider, data or safeguard is involved, and stop there.

## Rules

1. Name categories of providers, data and safeguards: "our hosting provider", "our database provider", "our media
   storage provider", "our transcription provider", "our email provider", "the video platforms you connect",
   "request logs", "encrypted backups".
2. Never name a vendor, hosting product, region, internal setup or implementation detail. A country is fine where the
   text must say where data is kept.
3. No outage or failure scenario unless the product owner approves that exact line. Recovery limits belong in the
   internal docs.
4. Make a commitment only where one must be stated, because the law or a requirement asks for it. Word it generally:
   "removed from our backups as they roll over on a regular schedule".
5. No exact timeframe unless the law requires one or the product owner asks for it. "Once we no longer need them for
   that" instead of a number of days. This includes how long uploaded recordings, renders and transcripts are kept.
6. Media-specific lines stay general and true: who owns uploaded recordings and the clips made from them, that
   transcripts and suggestions may be produced automatically by a provider acting for us, that we publish only where
   and when the user tells us to, and that people who appear or speak in a recording are the uploader's responsibility
   to have permission for. Do not promise accuracy of automatic transcripts or captions.
7. Write the product name as "Everyfield Studio" (confirmed: "Everyfield Studio", as in the app shell).

General does not mean false. Every line must still be true of the product, and no limit the product has goes away.

## Where the text lives

- Live source: `packages/public-pages/copy/privacy.md` and `terms.md` (and `home.md`). The static site
  (`apps/site`) and the editor's /privacy and /terms routes only render them. Format rules: `packages/public-pages/copy/README.md`.
- What the text must say: Google's and YouTube's requirements, checked by `apps/site/prerender.test.ts`. True answers
  about the build: `~/dev/everyfield-studio-design/copy/build-facts.md` (outside the repo).
  A requirement or case that asks the public text for a specific this skill forbids is wrong: reword it to the
  category. Google, YouTube and their required links are named because the requirement asks for them.

## Steps

1. Read these rules and the current text.
2. Edit the live source (and the prototype copy, if any). Change the page's `updated` date to the day of the final
   edit in both.
3. Run `bun test apps/site packages/public-pages`. A legal-copy guard test does not exist yet; it should refuse
   the obvious breaches: vendor names, exact timeframes, outage lines. A timeframe or outage line the law requires or
   the product owner approved goes in its allow list, as the exact line with the reason and the approval date. The
   test cannot judge tone or internal detail, so read every changed line against the rules yourself.
4. Take 390 and 1440 px screenshots of the page.
5. Put the complete final text in your summary. The copy owner (the product owner) OKs the
   final wording before landing.
