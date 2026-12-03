import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const dir = process.argv[2] ?? ".";
const out = process.argv[3] ?? join(dir, "AGENTS.md");
const meta = JSON.parse(readFileSync(join(dir, "metadata.json"), "utf8"));
const secText = readFileSync(join(dir, "rules/_sections.md"), "utf8");
const sections = [...secText.matchAll(/^## (\d+)\. (.+?) \((\w+)\)\n\n\*\*Impact:\*\* (.+?)\s*\n\*\*Description:\*\* (.+)$/gm)]
  .map(([, n, title, prefix, impact, desc]) => ({ n, title, prefix, impact, desc }));
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9 -]/g, "").replace(/ /g, "-");
const rules = readdirSync(join(dir, "rules")).filter((f) => f.endsWith(".md") && !f.startsWith("_")).map((f) => {
  const src = readFileSync(join(dir, "rules", f), "utf8");
  const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(src);
  const fm = Object.fromEntries(m[1].split("\n").map((l) => [l.slice(0, l.indexOf(":")).trim(), l.slice(l.indexOf(":") + 1).trim()]));
  let body = m[2].trim().replace(/^## .+\n+/, "").replace(/^\*\*Impact:[^\n]*\*\*\n+/, "");
  body = body.replace(/^\*\*([^*\n(]+?) \(([^\n]*)\):\*\*$/gm, "**$1: $2**");
  return { f, prefix: f.split("-")[0], ...fm, body };
});
let toc = "", main = "";
for (const s of sections) {
  const rs = rules.filter((r) => r.prefix === s.prefix).sort((a, b) => a.title.localeCompare(b.title, "en"));
  toc += `${s.n}. [${s.title}](#${slug(`${s.n}. ${s.title}`)}) — **${s.impact}**\n`;
  main += `---\n\n## ${s.n}. ${s.title}\n\n**Impact: ${s.impact}**\n\n${s.desc}\n\n`;
  rs.forEach((r, i) => {
    const id = `${s.n}.${i + 1}`;
    toc += `   - ${id} [${r.title}](#${slug(`${id} ${r.title}`)})\n`;
    main += `### ${id} ${r.title}\n\n**Impact: ${r.impact}${r.impactDescription ? ` (${r.impactDescription})` : ""}**\n\n${r.body}\n\n`;
  });
}
const refs = meta.references.map((u, i) => `${i + 1}. [${u}](${u})`).join("\n");
const doc = `# React Best Practices

**Version ${meta.version}**  
${meta.organization}  
${meta.date}

> **Note:**  
> ${meta.note}

---

## Abstract

${meta.abstract}

---

## Table of Contents

${toc}
${main}---

## References

${refs}
`;
writeFileSync(out, doc);
