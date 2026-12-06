/**
 * The public site studio.everyfield.app serves: home, privacy policy and terms, as static files anyone can open
 * signed-out (no API, no database, no redirect). Checks what Google and YouTube require each page to say
 * (spec: google-oauth-production.md, "What the public pages must contain"), whatever the final wording is.
 */
import { describe, expect, test } from "bun:test";
import { copy } from "@studio/public-pages/copy";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { buildSite, renderSite } from "./prerender.tsx";

const site = renderSite({ cssHref: "/assets/site.css" });
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");
const hrefs = (html: string) => [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);

const LIMITED_USE = "Everyfield Studio's use of information received from Google APIs will adhere to the Google API Services User Data Policy, including the Limited Use requirements.";

describe("AC:PUB-1 the three public pages are static and need no sign-in", () => {
  test("each page is a whole HTML document with the name, the stylesheet, and footer links to Privacy and Terms", () => {
    for (const file of ["index.html", "privacy.html", "terms.html"]) {
      const html = site[file]!;
      expect(html.startsWith("<!doctype html><html")).toBe(true);
      expect(text(html)).toContain("Everyfield Studio");
      expect(hrefs(html)).toEqual(expect.arrayContaining(["/privacy", "/terms", "/assets/site.css"]));
      // No script, so nothing can send a signed-out visitor elsewhere.
      expect(html).not.toContain("<script");
    }
  });

  test("the home page says what Studio does and is not only a sign-in page", () => {
    const home = text(site["index.html"]!);
    expect(home).toContain("What Studio does");
    expect(home).toMatch(/upload the full recording/i);
    expect(home).toMatch(/YouTube/);
  });

  test("the privacy policy says everything Google and YouTube require", () => {
    const html = site["privacy.html"]!;
    const t = text(html);
    expect(t).toContain(LIMITED_USE);
    expect(t).toContain("YouTube API Services");
    expect(hrefs(html).some((h) => /^https?:\/\/www\.google\.com\/policies\/privacy\/?$/.test(h!))).toBe(true);
    expect(hrefs(html)).toContain("https://security.google.com/settings/security/permissions");
    // Removing access in Google: Studio deletes what it holds from YouTube when it finds out.
    expect(t).toMatch(/Google refuses the connection, and Studio then deletes the YouTube tokens, the connected email address, and the channel name and ID it holds/);
    // Disconnect and a revoke both delete the whole connection row, the Google email included (connections.ts, connect-problem.ts).
    expect(t).toMatch(/If you click Disconnect, Studio deletes the YouTube tokens, the connected email address, and the channel name and ID it holds, right away/);
    // As the code does it (#17, #23): the next use of Studio notices removed access; Delete church removes the rows
    // first and only then asks Google.
    expect(t).toMatch(/finds out the next time it is used on that computer/);
    expect(t).toMatch(/removes the church's recordings[^.]*and then asks Google to end the YouTube connection/);
    expect(t).toMatch(/what we read/i);
    expect(t).toMatch(/what we keep/i);
    expect(t).toMatch(/who we share it with/i);
    expect(t).toMatch(/Questions about privacy\?/);
  });

  test("the terms link the YouTube Terms of Service and bind users to them", () => {
    const html = site["terms.html"]!;
    expect(hrefs(html)).toContain("https://www.youtube.com/t/terms");
    expect(text(html)).toContain("you agree to be bound by the YouTube Terms of Service");
  });

  test("AC:PUB-COPY-FINAL the approved copy: no draft note, open questions, sign-in button or notes for the builder", () => {
    for (const file of ["index.html", "privacy.html", "terms.html"]) {
      const html = site[file]!;
      expect(html).not.toContain("Draft wording.");
      expect(html).not.toContain("data-placeholder");
      expect(html).not.toMatch(/CONFIRM|Sign in\]|Layout notes|for Caleb|Approved by Sebastian|<!--/);
    }
    // The footer note in home.md is a layout note: the real footer is the shell's.
    expect(text(site["index.html"]!)).not.toContain("Footer (every page)");
  });
});

test("AC:PUB-5 Google's return page hands the code and state to the editor on this computer", () => {
  const html = renderSite({ cssHref: "/a.css", editorOrigin: "http://localhost:3000" })["youtube/callback.html"]!;
  expect(html).toContain('location.replace("http://localhost:3000/api/youtube/callback" + location.search)');
  expect(html).toContain('name="referrer" content="no-referrer"');
});

describe("AC:PUB-DRAFT-GUARD (#18) the site build refuses draft copy", () => {
  /** A dist/ as `vite build` leaves it: just the manifest naming the stylesheet. */
  const viteOutput = async () => {
    const dir = await mkdtemp(join(tmpdir(), "site-dist-"));
    await Bun.write(join(dir, ".vite/manifest.json"), JSON.stringify({ "src/styles.css": { file: "assets/site.css" } }));
    return { dir, url: pathToFileURL(`${dir}/`) };
  };

  test("an open question or a DRAFT header fails the build, names the pages, and writes no page", async () => {
    const { dir, url } = await viteOutput();
    try {
      const draft = {
        ...copy,
        privacy: copy.privacy.replace("## Contact", "## Contact\n\n[CONFIRM: which inbox answers privacy questions?]"),
        terms: `<!-- DRAFT for review -->\n${copy.terms}`,
      };
      const built = buildSite(url, { copy: draft });
      await expect(built).rejects.toThrow("The public pages still have draft copy");
      const message = await built.catch((e: Error) => e.message);
      expect(message).toContain("privacy.html: an open question ([CONFIRM: …]) is still in the copy");
      expect(message).toContain('terms.html: the copy is marked DRAFT (the "Draft wording" note shows)');
      expect(message).not.toContain("index.html");
      expect((await readdir(dir)).filter((f) => f.endsWith(".html"))).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("the final copy builds", async () => {
    const { dir, url } = await viteOutput();
    try {
      expect(await buildSite(url)).toEqual(["index.html", "privacy.html", "terms.html", "404.html", "youtube/callback.html"]);
      expect((await readdir(dir)).sort()).toEqual(["404.html", "index.html", "privacy.html", "terms.html", "youtube"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
