import { describe, expect, test } from "bun:test";
import { CAPTION_STYLE_IDS, captionLook, contrastRatio, distanceFromWhite, fixSpokenText, LIGHTENED_CHROMA, type LookInputs, MIN_CONTRAST, MIN_WHITE_DISTANCE, resolveColors, toOklch } from "../src/index.ts";

/** Degrees between two hues, 0..180. */
const hueGap = (a: number, b: number) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));
const readable = (c: string) => contrastRatio(c, "#000000") >= MIN_CONTRAST && distanceFromWhite(c) >= MIN_WHITE_DISTANCE;

describe("highlight colour", () => {
  test("AC:highlight a dark navy main colour (#1a1c25) is lightened into a clearly blue highlight, never grey", () => {
    const navy = "#1a1c25";
    const f = fixSpokenText(navy, "#ffd43b");
    expect(f.reason).toBe("tooDark");
    expect(readable(f.color)).toBe(true);
    const before = toOklch(navy);
    const after = toOklch(f.color);
    // Same hue (within a few degrees), and real chroma: a grey has about 0.
    expect(hueGap(before.h, after.h)).toBeLessThan(3);
    expect(after.c).toBeGreaterThanOrEqual(LIGHTENED_CHROMA - 0.005);
    // Blue: OKLCH hue in the blue range, and the blue channel clearly the strongest.
    expect(after.h).toBeGreaterThan(240);
    expect(after.h).toBeLessThan(300);
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(f.color.slice(i, i + 2), 16)) as [number, number, number];
    expect(b - Math.max(r, g)).toBeGreaterThan(60);
  });

  test("AC:highlight every dark colour with a hue keeps it when lightened; only black and true greys fall back", () => {
    for (const c of ["#1a1c25", "#1b2a6b", "#2d0a0a", "#0b3d1f", "#2a0b3d", "#3d2a0b", "#06303a"]) {
      const f = fixSpokenText(c, "#ffd43b");
      expect({ c, readable: readable(f.color), reason: f.reason }).toEqual({ c, readable: true, reason: "tooDark" });
      expect({ c, gap: hueGap(toOklch(c).h, toOklch(f.color).h) < 3 }).toEqual({ c, gap: true });
    }
    for (const c of ["#000000", "#111111", "#222222"]) expect(fixSpokenText(c, "#ffd43b")).toEqual({ color: "#ffd43b", changed: true, reason: "grey" });
  });

  test("AC:highlight the Karaoke box behind the spoken word is the same blue for a near-black navy, with readable text", () => {
    const k = resolveColors("KaraokeBanner", { colors: ["#1a1c25", "#ff5231"] });
    const o = toOklch(k.spokenBox.background);
    expect(hueGap(o.h, 275)).toBeLessThan(3);
    expect(o.c).toBeGreaterThanOrEqual(0.1);
    expect(contrastRatio(k.spokenBox.text, k.spokenBox.background)).toBeGreaterThanOrEqual(MIN_CONTRAST);
    // The same colour the text styles draw the spoken word in.
    expect(k.spokenBox.background).toBe(resolveColors("Bold", { colors: ["#1a1c25"] }).spokenText);
    // A dark colour that already reads as itself (#1b2a6b, a clear navy) stays the box as it is.
    expect(resolveColors("KaraokeBanner", { colors: ["#1b2a6b"] }).spokenBox.background).toBe("#1b2a6b");
  });

  test("AC:highlight a readable pick is used exactly as chosen", () => {
    for (const c of ["#ff5231", "#e63946", "#ffd43b", "#4fc3f7"]) expect(fixSpokenText(c, "#ffd43b")).toEqual({ color: c, changed: false });
  });

  test("AC:highlight default is the main brand colour; a picked highlight replaces it on the spoken word only", () => {
    const colors = ["#1a1c25", "#ff5231"];
    // Default (no pick): the main colour, lightened in its own hue, on every style that colours the spoken word.
    const def = resolveColors("Bold", { colors });
    expect(hueGap(toOklch(def.spokenText).h, toOklch("#1a1c25").h)).toBeLessThan(3);
    // Picked orange: used as is, with no note; titles and boxes keep the main colour.
    for (const id of CAPTION_STYLE_IDS) {
      const c = resolveColors(id, { colors, highlight: "#ff5231" });
      expect(c.spokenText).toBe("#ff5231");
      expect(c.titleBox.background).toBe(resolveColors(id, { colors }).titleBox.background);
      expect(c.notes.some((n) => n.includes("highlight"))).toBe(false);
    }
    // Karaoke's spoken-word box takes the highlight too (made readable as a panel).
    expect(resolveColors("KaraokeBanner", { colors, highlight: "#ff5231" }).spokenBox.background).not.toBe(resolveColors("KaraokeBanner", { colors }).spokenBox.background);
  });

  test("AC:highlight the clip's highlight wins, then the church's, then the main colour", () => {
    const inputs = (o: Partial<LookInputs>): LookInputs => ({
      clipStyle: null,
      clipShowTitle: null,
      churchStyle: null,
      churchShowTitle: null,
      clipPlacement: null,
      churchPlacement: null,
      clipLogo: { position: null, size: null },
      churchLogo: { position: null, size: null },
      clipHighlight: null,
      churchHighlight: null,
      scripture: { display: "off", reference: null, text: null },
      lines: [],
      title: "T",
      shortTitle: null,
      durationSeconds: 30,
      sermonSpeaker: null,
      churchSpeaker: null,
      brand: { name: "", colors: ["#1a1c25", "#ff5231"], font: null, logo: null, logoOn: false },
      ...o,
    });
    expect(captionLook(inputs({ clipHighlight: "#4fc3f7", churchHighlight: "#ff5231" })).props.brand?.highlight).toBe("#4fc3f7");
    expect(captionLook(inputs({ churchHighlight: "#FF5231" })).props.brand?.highlight).toBe("#ff5231");
    expect(captionLook(inputs({ clipHighlight: "main", churchHighlight: "#ff5231" })).props.brand?.highlight).toBeUndefined();
    // A role reads the church's colour when drawn: editing colour 2 moves the highlight with it.
    expect(captionLook(inputs({ churchHighlight: "second" })).props.brand?.highlight).toBe("#ff5231");
    expect(captionLook(inputs({ churchHighlight: "second", brand: { name: "", colors: ["#1a1c25", "#22aa55"], font: null, logo: null, logoOn: false } })).props.brand?.highlight).toBe("#22aa55");
    // A role whose colour was removed falls back to the main colour.
    expect(captionLook(inputs({ churchHighlight: "third" })).props.brand?.highlight).toBeUndefined();
    expect(captionLook(inputs({})).props.brand?.highlight).toBeUndefined();
  });
});
