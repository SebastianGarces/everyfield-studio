import { describe, expect, test } from "bun:test";
import {
  CAPTION_PLACEMENTS,
  CAPTION_STYLE_IDS,
  captionLook,
  captionTextTop,
  FRAME,
  inside,
  LOGO_GAP,
  LOGO_POSITIONS,
  LOGO_SIZE_BOXES,
  LOGO_SIZES,
  logoLayout,
  logoRect,
  LOWER_THIRD_SLOT,
  type LookInputs,
  overlaps,
  REGIONS,
  regionsFor,
  SAFE_ZONES,
  TITLE_MAX_HEIGHT,
  titleBox,
} from "../src/index.ts";

/** A wide wordmark, a square crest and a tall mark: the three shapes church logos come in. */
const ASPECTS = { wide: 4, square: 1, tall: 0.5 } as const;

const combos = function* () {
  for (const position of LOGO_POSITIONS)
    for (const size of LOGO_SIZES)
      for (const placement of CAPTION_PLACEMENTS)
        for (const [shape, aspect] of Object.entries(ASPECTS))
          for (const hasTag of [false, true])
            for (const hasLowerThird of [false, true]) yield { position, size, placement, shape, aspect, hasTag, hasLowerThird };
};

describe("logo size", () => {
  test("AC:logo-size every size keeps the logo's aspect ratio and stays inside its size's caps", () => {
    for (const size of LOGO_SIZES)
      for (const aspect of [8, 4, 2, 1, 0.5, 0.25]) {
        const r = logoRect(aspect, size);
        const b = LOGO_SIZE_BOXES[size];
        expect(r.width).toBeLessThanOrEqual(b.maxWidth);
        expect(r.height).toBeLessThanOrEqual(b.maxHeight);
        // Rounded to whole pixels: the ratio is within one pixel's worth.
        expect(Math.abs(r.width / r.height - aspect)).toBeLessThan(aspect * (1 / r.height + 1 / r.width) + 0.01);
      }
  });

  test("AC:logo-size a wide wordmark isn't tiny in its box, and each step up is bigger for every shape", () => {
    // The old fixed 150 x 90 box drew a 4:1 wordmark 150 x 38; Small now gives it about 210 x 52.
    expect(logoRect(4, "small").width).toBeGreaterThan(200);
    for (const aspect of Object.values(ASPECTS)) {
      const area = (s: (typeof LOGO_SIZES)[number]) => logoRect(aspect, s).width * logoRect(aspect, s).height;
      expect(area("medium")).toBeGreaterThan(area("small") * 1.4);
      expect(area("large")).toBeGreaterThan(area("medium") * 1.4);
    }
    // Shapes look about as heavy as each other at one size (area within about 2x: the height cap trims a tall mark).
    for (const size of LOGO_SIZES) {
      const areas = Object.values(ASPECTS).map((a) => logoRect(a, size).width * logoRect(a, size).height);
      expect(Math.max(...areas) / Math.min(...areas)).toBeLessThan(2.25);
    }
  });

  test("AC:logo-size a broken or zero size counts as square rather than failing the render", () => {
    expect(logoRect(Number.NaN, "small")).toEqual(logoRect(1, "small"));
    expect(logoRect(0, "large")).toEqual(logoRect(1, "large"));
  });
});

describe("logo placement", () => {
  test("AC:logo-position every combination keeps the logo inside its placement's safe zone", () => {
    for (const c of combos()) {
      const { logo } = logoLayout(c);
      expect({ ...c, inside: inside(logo, SAFE_ZONES[c.placement]) }).toEqual({ ...c, inside: true });
    }
  });

  test("AC:logo-position the logo never shares a row with the title, and the title stays centred on its box", () => {
    for (const c of combos()) {
      const { logo, titleTop } = logoLayout(c);
      const box = titleBox(c.placement);
      // The title block spans its full width from titleTop down: the logo is entirely above that row, or far below.
      const titleRow = { left: box.left, right: box.right, top: titleTop, bottom: titleTop + TITLE_MAX_HEIGHT + LOGO_GAP };
      expect({ ...c, overlap: overlaps(logo, titleRow) }).toEqual({ ...c, overlap: false });
      if (c.position.startsWith("top")) expect(titleTop).toBe(logo.bottom + LOGO_GAP);
      else expect(titleTop).toBe(REGIONS.title.top);
      // Same box with or without a logo, so the title's centre never moves sideways.
      if (c.placement === "center") expect((box.left + box.right) / 2).toBe(FRAME.width / 2);
    }
  });

  test("AC:logo-position top logos sit at the top; left, centre and right line up with the title's edges and centre", () => {
    for (const placement of CAPTION_PLACEMENTS) {
      const box = titleBox(placement);
      const at = (position: (typeof LOGO_POSITIONS)[number]) => logoLayout({ position, size: "medium", aspect: 2, placement, hasTag: false, hasLowerThird: false }).logo;
      expect(at("topLeft").left).toBe(box.left);
      expect(at("topRight").right).toBe(box.right);
      expect(Math.abs((at("topCenter").left + at("topCenter").right) / 2 - FRAME.width / 2)).toBeLessThanOrEqual(0.5);
      for (const p of ["topLeft", "topCenter", "topRight"] as const) expect(at(p).top).toBe(REGIONS.title.top);
    }
  });

  test("AC:logo-collisions bottom logos sit as low as is safe: just above each style's tallest captions, never meeting the tag or the button column", () => {
    for (const c of combos())
      for (const style of CAPTION_STYLE_IDS) {
      if (!c.position.startsWith("bottom")) continue;
      const { logo } = logoLayout({ ...c, style });
      const r = regionsFor(c.hasTag, c.placement);
      const key = { ...c, style };
      const textTop = captionTextTop(c.hasTag, c.placement, style);
      expect({ ...key, aboveCaptions: logo.bottom <= textTop - LOGO_GAP }).toEqual({ ...key, aboveCaptions: true });
      // As low as that allows (unless On air's lower third or the title's room holds it higher).
      if (!c.hasLowerThird) expect({ ...key, low: logo.bottom }).toEqual({ ...key, low: textTop - LOGO_GAP });
      // The tallest captions still fit their region, so this never reaches into a caption.
      expect(textTop).toBeGreaterThanOrEqual(r.captions.top);
      if (c.hasTag) expect({ ...key, tag: overlaps(logo, r.tag) }).toEqual({ ...key, tag: false });
      // The Reels/Shorts button column (x 880 and right) runs down the lower right, whatever the placement.
      expect({ ...key, right: logo.right <= 872 }).toEqual({ ...key, right: true });
      }
  });

  test("AC:logo-collisions with On air's lower third, a bottom logo sits above its slot on either side", () => {
    for (const c of combos()) {
      if (!c.position.startsWith("bottom") || !c.hasLowerThird) continue;
      const { logo } = logoLayout(c);
      const r = regionsFor(c.hasTag, c.placement);
      const slot = { left: r.lowerLeft.left, right: r.lowerLeft.right, top: r.lowerLeft.bottom - LOWER_THIRD_SLOT, bottom: r.lowerLeft.bottom };
      expect({ ...c, overlap: overlaps(logo, slot) }).toEqual({ ...c, overlap: false });
    }
  });

  test("AC:logo-position the defaults are top left and small: a clip with no choice keeps the look it had", () => {
    const d = logoLayout({ aspect: 1, hasTag: false, hasLowerThird: false });
    expect(d).toEqual(logoLayout({ position: "topLeft", size: "small", placement: "center", aspect: 1, hasTag: false, hasLowerThird: false }));
    expect(d.logo.left).toBe(REGIONS.title.left);
    expect(d.logo.top).toBe(REGIONS.title.top);
  });
});

describe("logo choice on a clip", () => {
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
    title: "Who is like the Lord?",
    shortTitle: null,
    durationSeconds: 30,
    sermonSpeaker: null,
    churchSpeaker: null,
    brand: { name: "Grace Church", colors: [], font: null, logo: "data:image/png;base64,AA", logoOn: true },
    ...o,
  });

  test("AC:logo-stamp the clip's own position and size win; a clip with none follows the church's, then the default", () => {
    const church = { position: "bottomRight", size: "large" } as const;
    expect(captionLook(inputs({ clipLogo: { position: "topCenter", size: "medium" }, churchLogo: church })).props.brand).toMatchObject({ logoPosition: "topCenter", logoSize: "medium" });
    expect(captionLook(inputs({ churchLogo: church })).props.brand).toMatchObject({ logoPosition: "bottomRight", logoSize: "large" });
    expect(captionLook(inputs({})).props.brand).toMatchObject({ logoPosition: "topLeft", logoSize: "small" });
  });

  test("AC:logo-stamp no logo shown: no position or size reaches the render", () => {
    const b = captionLook(inputs({ brand: { name: "", colors: [], font: null, logo: "x", logoOn: false }, churchLogo: { position: "topRight", size: "large" } })).props.brand;
    expect(b?.logo).toBeUndefined();
    expect(b?.logoPosition).toBeUndefined();
  });
});
