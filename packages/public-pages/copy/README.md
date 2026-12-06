# Public page copy

The words on studio.everyfield.app (`/`, `/privacy`, `/terms`) and on the editor's own Privacy and Terms pages.
This folder is the only place they live. To put in the final copy, replace `home.md`, `privacy.md` and `terms.md`
and keep the same Markdown: `#` title, `##` sections, paragraphs, `-` or `1.` lists, `**bold**`, `[text](url)` and
`---` between home-page sections. HTML comments are not shown.

Anything else in `[square brackets]` shows as a highlighted open question, and a `[CONFIRM: …]` anywhere marks the
page as a draft (a "Draft wording" note at the top). Remove them all for the final copy.
While any of them (or a `<!-- DRAFT` header) is left, the public site's build (`apps/site`) fails, so a draft
can't be deployed to studio.everyfield.app.

Changing `privacy.md` or `terms.md` asks everyone using the editor to agree again.

`packages/public-pages/src/copy.test.ts` checks what Google and YouTube require each page to say.
