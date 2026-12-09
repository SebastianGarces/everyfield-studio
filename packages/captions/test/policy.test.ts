import { describe, expect, test } from "bun:test";
import {
  boxWidth,
  CAPTION_STYLE_IDS,
  contrastRatio,
  fitTitle,
  fixOutlinedText,
  fixPanel,
  FLOOR_RATIO,
  inside,
  layoutCaption,
  MIN_CONTRAST,
  REGIONS,
  resolveCaptionLook,
  resolveColors,
  SAFE_ZONE,
  titleLeft,
  titleShown,
} from "../src/index.ts";

/** A fake font: every character is 0.55 em wide. */
const measure = (text: string, size: number) => text.length * size * 0.55;

describe("title policy", () => {
  const o = { maxWidth: 600, sizes: [60, 54, 48] };

  test("a title that fits uses the largest size on at most 2 lines", () => {
    const fit = fitTitle("Our Greatest Problem", undefined, o, measure);
    expect(fit.fit).toBe("title");
    expect(fit.fontSize).toBe(60);
    expect(fit.lines.length).toBeLessThanOrEqual(2);
  });

  test("a long title shrinks below the style's sizes before giving up, and is never cut with …", () => {
    const title = "Our Greatest Problem Was Never Ignorance But Our Hearts";
    const fit = fitTitle(title, undefined, o, measure);
    expect(fit.fit).toBe("title");
    expect(fit.fontSize).toBeLessThan(48);
    expect(fit.fontSize).toBeGreaterThanOrEqual(Math.round(48 * FLOOR_RATIO));
    expect(fit.lines).toHaveLength(2);
    expect(fit.lines.join(" ")).toBe(title);
    expect(fit.lines.join("")).not.toContain("…");
  });

  test("too long even at the floor: the short title is used", () => {
    const title = "When the greatest problem of all humanity was never ignorance but always the human heart and its sin";
    const fit = fitTitle(title, "Our Greatest Problem", o, measure);
    expect(fit.fit).toBe("shortTitle");
    expect(fit.text).toBe("Our Greatest Problem");
    expect(fit.fontSize).toBe(60);
  });

  test("neither fits: the whole shorter text at the floor size on more lines, never cut, never wider than the box", () => {
    const title = "When the greatest problem of all humanity was never ignorance but always the human heart and its sin";
    const fit = fitTitle(title, undefined, o, measure);
    expect(fit.fit).toBe("overflow");
    expect(fit.lines.join(" ")).toBe(title);
    expect(fit.lines.length).toBeGreaterThan(2);
    for (const l of fit.lines) expect(measure(l, fit.fontSize)).toBeLessThanOrEqual(o.maxWidth);
  });

  test("the top title toggle: style defaults from the spec, the banner turns off for plain Karaoke, no title draws nothing", () => {
    expect(CAPTION_STYLE_IDS.filter((id) => titleShown(id, { title: "T" }))).toEqual(["KaraokeBanner", "Clean", "OnAir", "Glow"]);
    expect(titleShown("CaptionsOnly", { title: "T", showTitle: true })).toBe(true);
    expect(titleShown("Clean", { title: "T", showTitle: false })).toBe(false);
    expect(titleShown("KaraokeBanner", { title: "T", showTitle: false })).toBe(false);
    expect(titleShown("OnAir", { title: "  " })).toBe(false);
  });
});

describe("safe zone", () => {
  test("AC:safe-zone the zone is Meta's 14% top / 35% bottom / 6% sides, left of the Reels and Shorts buttons", () => {
    expect(SAFE_ZONE.top).toBeGreaterThan(0.14 * 1920);
    expect(SAFE_ZONE.bottom).toBeLessThanOrEqual(0.65 * 1920);
    expect(SAFE_ZONE.left).toBeGreaterThanOrEqual(0.06 * 1080);
    expect(SAFE_ZONE.right).toBeLessThanOrEqual(880);
  });

  test("AC:safe-zone every layout region sits inside the safe zone, and the title never overlaps the logo", () => {
    for (const [name, r] of Object.entries(REGIONS)) expect({ name, inside: inside(r, SAFE_ZONE) }).toEqual({ name, inside: true });
    expect(titleLeft(true)).toBeGreaterThanOrEqual(REGIONS.logo.right);
    expect(REGIONS.lowerLeft.bottom).toBeLessThanOrEqual(REGIONS.captions.top);
  });

  test("caption lines are laid out to fit the caption width, shrinking before wrapping past 2 rows", () => {
    const words = "THE GREATEST PROBLEM WAS NOT IGNORANCE".split(" ");
    const lay = layoutCaption(words, { sizes: [118, 106], maxWidth: boxWidth(REGIONS.captions), maxLines: 2, gap: 22, measure });
    expect(lay.rows.length).toBeLessThanOrEqual(2);
    expect(lay.rows.flat()).toEqual(words.map((_, i) => i));
    for (const row of lay.rows) {
      const w = row.reduce((s, i, k) => s + measure(words[i]!, lay.fontSize) + (k ? 22 : 0), 0);
      expect(w).toBeLessThanOrEqual(boxWidth(REGIONS.captions));
    }
  });
});

describe("brand colours and the contrast fix", () => {
  test("AC:brand-contrast text on any panel reads at 4.5:1 or better (white or dark text, else a darker panel)", () => {
    for (let r = 0; r < 256; r += 17)
      for (let g = 0; g < 256; g += 17)
        for (let b = 0; b < 256; b += 17) {
          const hex = `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
          const p = fixPanel(hex);
          expect(contrastRatio(p.text, p.background)).toBeGreaterThanOrEqual(MIN_CONTRAST);
        }
  });

  test("AC:brand-contrast pale yellow gets dark text and keeps its colour; a mid-tone panel is darkened", () => {
    expect(fixPanel("#fff59d")).toEqual({ background: "#fff59d", text: "#111111", changed: false });
    const mid = fixPanel("#e0457b"); // a pink where neither white nor near-black reach 4.5:1
    if (mid.changed) expect(contrastRatio("#ffffff", mid.background)).toBeGreaterThanOrEqual(MIN_CONTRAST);
    expect(contrastRatio(mid.text, mid.background)).toBeGreaterThanOrEqual(MIN_CONTRAST);
  });

  test("AC:brand-contrast a dark brand colour on the spoken word is lightened to read against its black outline", () => {
    const fixed = fixOutlinedText("#1b2a6b");
    expect(fixed.changed).toBe(true);
    expect(contrastRatio(fixed.color, "#000000")).toBeGreaterThanOrEqual(MIN_CONTRAST);
    expect(fixOutlinedText("#ffd43b")).toEqual({ color: "#ffd43b", changed: false });
  });

  test("AC:brand-contrast brand colour 1 replaces every main element in every style, colour 2 the accents, and fixes are explained", () => {
    for (const id of CAPTION_STYLE_IDS) {
      const c = resolveColors(id, { colors: ["#1b2a6b", "#f2c14e"] });
      expect(c.titleBox.background).toBe("#1b2a6b");
      expect(c.titleBox.text).toBe("#ffffff");
      expect(c.spokenBox.background).toBe("#1b2a6b");
      for (const p of [c.titleBox, c.spokenBox, c.nameBlock, c.scripture]) expect(contrastRatio(p.text, p.background)).toBeGreaterThanOrEqual(MIN_CONTRAST);
      expect(c.accent).toBe("#f2c14e");
    }
    expect(resolveColors("Bold", { colors: ["#1b2a6b"] }).notes).toEqual(["We lightened your brand color on the spoken word so it stands out from its outline."]);
    const pink = resolveColors("KaraokeBanner", { colors: ["#e0457b"] });
    expect(pink.notes.every((n) => n.startsWith("We darkened the panel behind your"))).toBe(true);
    // No brand: the style's own look, and no notes.
    expect(resolveColors("KaraokeBanner").notes).toEqual([]);
    // Invalid colours are ignored.
    expect(resolveColors("KaraokeBanner", { colors: ["red"] }).spokenBox.background).toBe("#ffd43b");
  });
});

describe("default look: Captions only", () => {
  test("AC:default-style no style chosen resolves to Captions only with the title and scripture forced off (and it has no lower third)", () => {
    expect(resolveCaptionLook(null)).toEqual({ style: "CaptionsOnly", overrides: { showTitle: false, scripture: undefined } });
    expect(resolveCaptionLook(undefined).style).toBe("CaptionsOnly");
    const props = { title: "A title", showTitle: true, ...resolveCaptionLook(null).overrides };
    expect(titleShown("CaptionsOnly", props)).toBe(false);
    expect(props.scripture).toBeUndefined();
    // A chosen style is used as is.
    expect(resolveCaptionLook("Bold")).toEqual({ style: "Bold", overrides: {} });
  });

  test("AC:default-style the spoken word is yellow without a brand, the main brand colour with one (after the contrast fix)", () => {
    expect(resolveColors("CaptionsOnly").spokenText).toBe("#ffd43b");
    expect(resolveColors("CaptionsOnly", { colors: ["#e63946", "#457b9d"] }).spokenText).toBe("#e63946");
    const dark = resolveColors("CaptionsOnly", { colors: ["#1b2a6b"] });
    expect(dark.spokenText).not.toBe("#1b2a6b");
    expect(contrastRatio(dark.spokenText, "#000000")).toBeGreaterThanOrEqual(MIN_CONTRAST);
    expect(dark.notes).toEqual(["We lightened your brand color on the spoken word so it stands out from its outline."]);
  });
});
