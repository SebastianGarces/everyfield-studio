/**
 * The small slice of Markdown the copy files use: `#`–`###` headings, paragraphs, `-` and `1.` lists, `---`,
 * `**bold**`, `[text](url)`, bare URLs and HTML comments (dropped). Anything else in `[square brackets]` is a
 * placeholder the copy owner has not filled yet, such as `[CONFIRM: …]` or `[Sign in]`; it renders highlighted.
 *
 * Hand-rolled on purpose: the copy files are ours, the grammar is tiny, and the same parse must run in the web app,
 * the static site build and the tests with no extra dependency.
 */

export type Inline =
  | { kind: "text"; text: string }
  | { kind: "bold"; children: Inline[] }
  | { kind: "link"; href: string; children: Inline[] }
  | { kind: "placeholder"; text: string };

export type Block =
  | { kind: "heading"; level: 1 | 2 | 3; children: Inline[]; text: string }
  | { kind: "paragraph"; children: Inline[]; text: string }
  | { kind: "list"; ordered: boolean; items: Inline[][] }
  | { kind: "rule" };

const stripComments = (md: string) => md.replace(/<!--[\s\S]*?-->/g, "");

export function parseBlocks(md: string): Block[] {
  const blocks: Block[] = [];
  let para: string[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  const flush = () => {
    if (para.length) {
      const text = para.join(" ");
      blocks.push({ kind: "paragraph", children: parseInline(text), text });
      para = [];
    }
    if (list) {
      blocks.push({ kind: "list", ordered: list.ordered, items: list.items.map(parseInline) });
      list = null;
    }
  };
  for (const raw of stripComments(md).split("\n")) {
    const line = raw.trim();
    if (!line) {
      flush();
      continue;
    }
    const heading = /^(#{1,3})\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      const text = heading[2]!;
      blocks.push({ kind: "heading", level: heading[1]!.length as 1 | 2 | 3, children: parseInline(text), text });
      continue;
    }
    if (/^(-{3,}|\*{3,})$/.test(line)) {
      flush();
      blocks.push({ kind: "rule" });
      continue;
    }
    const item = /^(?:([-*])|(\d+)\.)\s+(.*)$/.exec(line);
    if (item) {
      const ordered = item[2] !== undefined;
      if (para.length || (list && list.ordered !== ordered)) flush();
      list ??= { ordered, items: [] };
      list.items.push(item[3]!);
      continue;
    }
    if (list) {
      // A wrapped line continues the last list item.
      list.items[list.items.length - 1] += ` ${line}`;
      continue;
    }
    para.push(line);
  }
  flush();
  return blocks;
}

const INLINE = /\*\*(.+?)\*\*|\[([^\]]+)\]\(([^)\s]+)\)|\[([^\]]+)\]|(https?:\/\/[^\s<]+[^\s<.,;:!?)"'])/g;

export function parseInline(text: string): Inline[] {
  const out: Inline[] = [];
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index > last) out.push({ kind: "text", text: text.slice(last, m.index) });
    if (m[1] !== undefined) out.push({ kind: "bold", children: parseInline(m[1]) });
    else if (m[2] !== undefined) out.push({ kind: "link", href: m[3]!, children: parseInline(m[2]) });
    else if (m[4] !== undefined) out.push({ kind: "placeholder", text: m[4] });
    else out.push({ kind: "link", href: m[5]!, children: [{ kind: "text", text: m[5]! }] });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ kind: "text", text: text.slice(last) });
  return out;
}

/** True while the copy still carries the owner's open questions or says it is a draft. */
export function isDraft(md: string): boolean {
  return /\[CONFIRM:/.test(md) || /<!--\s*DRAFT\b/.test(md);
}

/** Split a page at its `---` rules, for pages laid out as separate sections (the home page). */
export function sections(blocks: Block[]): Block[][] {
  const out: Block[][] = [[]];
  for (const b of blocks) {
    if (b.kind === "rule") out.push([]);
    else out[out.length - 1]!.push(b);
  }
  return out.filter((s) => s.length > 0);
}

export function plainText(inlines: Inline[]): string {
  return inlines.map((i) => (i.kind === "text" || i.kind === "placeholder" ? i.text : plainText(i.children))).join("");
}
