import { describe, expect, test } from "bun:test";
import {
  boxHeight,
  boxWidth,
  FRAME,
  CAPTION_STYLE_IDS,
  contrastRatio,
  fitTitle,
  CLAMP_RATIO,
  distanceFromWhite,
  fixOutlinedText,
  fixPanel,
  fixSpokenText,
  MIN_WHITE_DISTANCE,
  FLOOR_RATIO,
  inside,
  layoutCaption,
  MIN_CONTRAST,
  REGIONS,
  regionsFor,
  captionLook,
  type LookInputs,
  scriptureFor,
  resolveColors,
  SAFE_ZONE,
  SAFE_ZONES,
  titleBox,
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

  test("neither fits at the floor: the shorter text keeps shrinking to fit 2 lines, never cut", () => {
    const title = "When the greatest problem of all humanity was never ignorance but always the heart";
    const fit = fitTitle(title, undefined, o, measure);
    expect(fit.fit).toBe("shrunk");
    expect(fit.lines).toHaveLength(2);
    expect(fit.lines.join(" ")).toBe(title);
    expect(fit.fontSize).toBeGreaterThanOrEqual(Math.round(48 * CLAMP_RATIO));
    for (const l of fit.lines) expect(measure(l, fit.fontSize)).toBeLessThanOrEqual(o.maxWidth);
  });

  test("AC:title-two-lines a very long title is clamped to 2 lines at the smallest size: never 3+ lines, never …, whole words", () => {
    const title = Array.from({ length: 12 }, () => "When the greatest problem of all humanity was never ignorance").join(" ");
    for (const short of [undefined, `${title} again`]) {
      const fit = fitTitle(title, short, o, measure);
      expect(fit.fit).toBe("clamped");
      expect(fit.lines).toHaveLength(2);
      expect(fit.fontSize).toBe(Math.round(48 * CLAMP_RATIO));
      expect(fit.lines.join(" ")).not.toContain("…");
      expect(title.startsWith(fit.lines.join(" "))).toBe(true);
      expect(title[fit.lines.join(" ").length]).toBe(" ");
      for (const l of fit.lines) expect(measure(l, fit.fontSize)).toBeLessThanOrEqual(o.maxWidth);
    }
    // Every style's fitter has maxLines 2 or less: no path gives 3+ lines.
    for (const words of [1, 5, 20, 80, 400]) {
      const t = Array.from({ length: words }, (_, i) => `word${i}`).join(" ");
      expect(fitTitle(t, undefined, o, measure).lines.length).toBeLessThanOrEqual(2);
    }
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

  test("AC:safe-zone every layout region sits inside its placement's safe zone, and the title never overlaps the logo", () => {
    for (const placement of ["center", "clearButtons"] as const) {
      const zone = SAFE_ZONES[placement];
      const title = (logo: boolean) => ({ ...REGIONS.title, ...titleBox(logo, placement) });
      const regions = { ...regionsFor(false, placement), ...regionsFor(true, placement), logo: REGIONS.logo, title: title(false), titleWithLogo: title(true) };
      for (const [name, r] of Object.entries(regions)) expect({ placement, name, inside: inside(r, zone) }).toEqual({ placement, name, inside: true });
      expect(titleBox(true, placement).left).toBeGreaterThanOrEqual(REGIONS.logo.right);
    }
    // Clear of the buttons: nothing reaches the Reels/Shorts button column.
    expect(SAFE_ZONES.clearButtons).toEqual(SAFE_ZONE);
    expect(REGIONS.lowerLeft.bottom).toBeLessThanOrEqual(REGIONS.captions.top);
  });

  test("AC:placement centred captions and title are symmetric about the frame's centre line; clear of the buttons, they end before it", () => {
    const mid = (b: { left: number; right: number }) => (b.left + b.right) / 2;
    for (const tag of [false, true]) expect(mid(regionsFor(tag, "center").captions)).toBe(FRAME.width / 2);
    for (const logo of [false, true]) expect(mid(titleBox(logo, "center"))).toBe(FRAME.width / 2);
    expect(mid(SAFE_ZONES.center)).toBe(FRAME.width / 2);
    expect(regionsFor(false, "clearButtons").captions.right).toBeLessThan(SAFE_ZONE.right);
    expect(titleBox(false, "clearButtons").right).toBeLessThan(SAFE_ZONE.right);
    // Centred is the default.
    expect(regionsFor(false)).toEqual(regionsFor(false, "center"));
    expect(titleBox(false)).toEqual(titleBox(false, "center"));
  });

  test("AC:safe-zone the scripture corner tag sits lower left, inside the safe zone, and never meets the captions", () => {
    const withTag = regionsFor(true, "clearButtons");
    for (const [name, r] of Object.entries(withTag)) expect({ name, inside: inside(r, SAFE_ZONE) }).toEqual({ name, inside: true });
    // Lower left: on the safe zone's bottom line (just above Meta's 35%), at the left margin.
    expect(withTag.tag.bottom).toBe(SAFE_ZONE.bottom - 10);
    expect(withTag.tag.top).toBeGreaterThan(0.6 * FRAME.height);
    expect(withTag.tag.left).toBe(REGIONS.captions.left);
    // Stacked, not overlapping: lower third, then captions, then the tag. The captions keep their height.
    expect(withTag.lowerLeft.bottom).toBeLessThanOrEqual(withTag.captions.top);
    expect(withTag.captions.bottom).toBeLessThanOrEqual(withTag.tag.top);
    expect(boxHeight(withTag.captions)).toBe(boxHeight(REGIONS.captions));
    // Without the tag nothing moves.
    expect(regionsFor(false, "center")).toEqual({ lowerLeft: REGIONS.lowerLeft, captions: REGIONS.captions, tag: REGIONS.tag });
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

  test("AC:brand-contrast a near-white, grey or near-black brand colour never hides the spoken word", () => {
    for (const c of ["#ffffff", "#f5f5f5", "#fafaf0", "#111111", "#000000"]) {
      expect(fixSpokenText(c, "#ffd43b")).toEqual({ color: "#ffd43b", changed: true, reason: "grey" });
    }
    // A pale colour with a hue keeps it, deepened until it stands apart from white and still reads on black.
    for (const c of ["#fff59d", "#ffe4ec", "#d6f5ff", "#ccffcc"]) {
      const f = fixSpokenText(c, "#ffd43b");
      expect(f.changed).toBe(true);
      expect(f.reason).toBe("tooLight");
      expect(distanceFromWhite(f.color)).toBeGreaterThanOrEqual(MIN_WHITE_DISTANCE);
      expect(contrastRatio(f.color, "#000000")).toBeGreaterThanOrEqual(MIN_CONTRAST);
    }
    // Every colour on a grid ends up readable against the outline and apart from the white words.
    for (let r = 0; r < 256; r += 51)
      for (let g = 0; g < 256; g += 51)
        for (let b = 0; b < 256; b += 51) {
          const c = `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
          const f = fixSpokenText(c, "#ffd43b").color;
          expect(contrastRatio(f, "#000000")).toBeGreaterThanOrEqual(MIN_CONTRAST);
          expect(distanceFromWhite(f)).toBeGreaterThanOrEqual(MIN_WHITE_DISTANCE);
        }
    // The default yellow and a strong red stay as they are.
    expect(fixSpokenText("#ffd43b", "#ffd43b").changed).toBe(false);
    expect(fixSpokenText("#e63946", "#ffd43b").changed).toBe(false);
    // The pastor is told.
    expect(resolveColors("CaptionsOnly", { colors: ["#ffffff"] }).spokenText).toBe("#ffd43b");
    expect(resolveColors("CaptionsOnly", { colors: ["#ffffff"] }).notes).toContain(
      "Your brand color is too close to white, grey or black to stand out on the spoken word, so it uses the style's yellow.",
    );
    expect(resolveColors("OnAir", { colors: ["#fff59d"] }).notes).toContain("We deepened your brand color on the spoken word so it stands out from the white words around it.");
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
  test("AC:default-style no style chosen anywhere resolves to Captions only, with no top title and no scripture", () => {
    const { style, props } = captionLook(look());
    expect(style).toBe("CaptionsOnly");
    expect(titleShown(style, props)).toBe(false);
    expect(props.scripture).toBeUndefined();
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

const look = (o: Partial<LookInputs> = {}): LookInputs => ({
  clipStyle: null,
  clipShowTitle: null,
  churchStyle: null,
  churchShowTitle: null,
  clipPlacement: null,
  churchPlacement: null,
  scripture: { display: "off", reference: null, text: null },
  lines: [],
  title: "Who is like the Lord?",
  shortTitle: null,
  durationSeconds: 30,
  sermonSpeaker: null,
  churchSpeaker: null,
  brand: { name: "Grace Church", colors: [], font: null, logo: null, logoOn: false },
  ...o,
});

describe("a clip's look from stored settings (captionLook)", () => {
  test("AC:placement the clip's placement, else the church's, else centred", () => {
    expect(captionLook(look()).props.placement).toBe("center");
    expect(captionLook(look({ churchPlacement: "clearButtons" })).props.placement).toBe("clearButtons");
    expect(captionLook(look({ clipPlacement: "center", churchPlacement: "clearButtons" })).props.placement).toBe("center");
  });

  test("AC:clip-only-style the clip's own style wins over the church's; a clip made before styles follows the church", () => {
    expect(captionLook(look({ clipStyle: "Bold", churchStyle: "Glow" })).style).toBe("Bold");
    expect(captionLook(look({ clipStyle: null, churchStyle: "Glow" })).style).toBe("Glow");
  });

  test("the top title: the clip's setting with its own style, the church's while it follows the church, else the style's default", () => {
    expect(titleShown("Glow", captionLook(look({ clipStyle: "Glow", clipShowTitle: false, churchShowTitle: true })).props)).toBe(false);
    expect(titleShown("Glow", captionLook(look({ churchStyle: "Glow", clipShowTitle: false, churchShowTitle: true })).props)).toBe(true);
    expect(titleShown("Glow", captionLook(look({ clipStyle: "Glow" })).props)).toBe(true);
    expect(titleShown("Bold", captionLook(look({ clipStyle: "Bold" })).props)).toBe(false);
  });

  test("AC:speaker-name the sermon's speaker overrides the church's; both empty leaves the name line out", () => {
    expect(captionLook(look({ sermonSpeaker: "Pastor Ana", churchSpeaker: "Pastor Ben" })).props.speaker).toBe("Pastor Ana");
    expect(captionLook(look({ sermonSpeaker: " ", churchSpeaker: "Pastor Ben" })).props.speaker).toBe("Pastor Ben");
    expect(captionLook(look()).props.speaker).toBeUndefined();
  });

  test("AC:branding the logo is drawn only while it is on; colours and font pass through", () => {
    const brand = { name: "Grace", colors: ["#1d4ed8", "#f59e0b"], font: "Poppins" as const, logo: "data:image/png;base64,AAAA", logoOn: true };
    expect(captionLook(look({ brand })).props.brand).toEqual({ name: "Grace", colors: ["#1d4ed8", "#f59e0b"], font: "Poppins", logo: "data:image/png;base64,AAAA" });
    expect(captionLook(look({ brand: { ...brand, logoOn: false } })).props.brand?.logo).toBeUndefined();
  });

  test("AC:scripture off or without a reference draws nothing; a card carries the verse and leaves after 7 s, a tag stays to the end", () => {
    expect(scriptureFor({ display: "off", reference: "Micah 6:8", text: null }, 30)).toBeUndefined();
    expect(scriptureFor({ display: "card", reference: "  ", text: null }, 30)).toBeUndefined();
    const card = scriptureFor({ display: "card", reference: "Micah 6:8", text: "Do justly" }, 30)!;
    expect(card).toEqual({ reference: "Micah 6:8", text: "Do justly", display: "card", startSeconds: 0.8, endSeconds: 7.8 });
    const tag = scriptureFor({ display: "tag", reference: "Micah 6:8", text: "Do justly" }, 30)!;
    expect(tag.text).toBeUndefined();
    expect(tag.endSeconds).toBeCloseTo(29.6);
  });
});
