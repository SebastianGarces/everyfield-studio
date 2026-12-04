import { expect, test } from "bun:test";
import { copy } from "./copy.ts";
import { parseBlocks, parseInline } from "./markdown.ts";
import { agreementVersion } from "./pages.tsx";

test("links, bare URLs, bold and open questions are told apart", () => {
  expect(parseInline("See [our Privacy Policy](/privacy), https://www.youtube.com/t/terms. **Note** [CONFIRM: day]")).toEqual([
    { kind: "text", text: "See " },
    { kind: "link", href: "/privacy", children: [{ kind: "text", text: "our Privacy Policy" }] },
    { kind: "text", text: ", " },
    { kind: "link", href: "https://www.youtube.com/t/terms", children: [{ kind: "text", text: "https://www.youtube.com/t/terms" }] },
    { kind: "text", text: ". " },
    { kind: "bold", children: [{ kind: "text", text: "Note" }] },
    { kind: "text", text: " " },
    { kind: "placeholder", text: "CONFIRM: day" },
  ]);
});

test("comments (layout notes) never reach the page", () => {
  const text = JSON.stringify(parseBlocks(copy.home));
  expect(text).not.toContain("Layout notes");
});

test("any change to the privacy policy or terms changes the agreement version; the home page does not", () => {
  const v = agreementVersion(copy);
  expect(agreementVersion({ ...copy, privacy: `${copy.privacy} ` })).not.toBe(v);
  expect(agreementVersion({ ...copy, terms: `${copy.terms}.` })).not.toBe(v);
  expect(agreementVersion({ privacy: copy.privacy, terms: copy.terms })).toBe(v);
});
