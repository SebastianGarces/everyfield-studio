import { measureText } from "@remotion/layout-utils";
import type React from "react";
import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { continueRender, delayRender, Img, interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { type ResolvedColors, resolveColors } from "../brand.ts";
import { type Box, boxWidth, layoutCaption, logoLayout, REGIONS, regionsFor, titleBox } from "../layout.ts";
import { SPRINGS } from "../motion.ts";
import { titleShown } from "../styles.ts";
import { CAPTION_STYLES } from "../styles.ts";
import { buildTimeline, frameState, type FrameState, type StyleState, styleState, type Timeline, type TimedLine } from "../timing.ts";
import { fitTitle, type TitleFit } from "../title-fit.ts";
import type { CaptionLayerProps, CaptionStyleId } from "../types.ts";
import { type FontFace, fontCss, FONTS, fontsReady } from "./fonts.ts";

export const nonBlank = (s?: string): s is string => typeof s === "string" && s.trim().length > 0;

/** Everything a style needs, resolved once per render: props, timeline, readable colours, logo and title flags. */
export interface StyleContext {
  id: CaptionStyleId;
  props: CaptionLayerProps;
  timeline: Timeline;
  colors: ResolvedColors;
  hasLogo: boolean;
  hasTitle: boolean;
  /**
   * Where the lower-left stack, captions and scripture tag go on this clip (they move up when the tag is on; the
   * captions' width follows `props.placement`), and the title block's edges.
   */
  regions: { lowerLeft: Box; captions: Box; tag: Box; title: { left: number; right: number; top: number }; logo: (Box & { ink: LogoInk }) | null };
  /** The church's font, or the style's own `fallback`. */
  font: (fallback: FontFace) => FontFace;
}

const Ctx = createContext<StyleContext | null>(null);

export const StyleProvider: React.FC<{ id: CaptionStyleId; props: CaptionLayerProps; children: React.ReactNode }> = ({ id, props, children }) => {
  const logoSrc = nonBlank(props.brand?.logo) ? props.brand!.logo! : null;
  const ink = useLogoInk(logoSrc);
  const value = useMemo<StyleContext>(() => {
    const hasTag = props.scripture?.display === "tag" && nonBlank(props.scripture.reference);
    const box = titleBox(props.placement);
    // The logo is laid out once its size is known; until then (one load, held by delayRender) nothing is drawn.
    const logo =
      logoSrc && ink
        ? logoLayout({
            position: props.brand?.logoPosition,
            size: props.brand?.logoSize,
            aspect: ink.aspect,
            placement: props.placement,
            hasTag,
            hasLowerThird: id === "OnAir" && (nonBlank(props.speaker) || nonBlank(props.brand?.name)),
            style: id,
          })
        : null;
    return {
      id,
      props,
      timeline: buildTimeline(props.lines, props.fps),
      colors: resolveColors(id, props.brand),
      hasLogo: logoSrc != null,
      hasTitle: titleShown(id, props),
      regions: {
        ...regionsFor(hasTag, props.placement),
        title: { ...box, top: logo?.titleTop ?? REGIONS.title.top },
        logo: logo && ink ? { ...logo.logo, ink } : null,
      },
      font: (fallback) => (props.brand?.font ? FONTS[props.brand.font] : fallback),
    };
  }, [id, props, logoSrc, ink]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
};

/**
 * The visible part of a logo: the box around its non-transparent pixels, as fractions of the image, and that box's
 * width / height. Church logos often come with wide transparent margins (a 600 x 600 PNG whose mark fills the middle
 * half), which made the mark look small for the room it was given; the logo is drawn by this box instead.
 */
export interface LogoInk {
  aspect: number;
  /** The visible box within the image, 0..1. */
  x: number;
  y: number;
  w: number;
  h: number;
}

const FULL_IMAGE = { x: 0, y: 0, w: 1, h: 1 };

/** Scan an image's alpha for its visible box. Null if the canvas can't be read (a cross-origin image). */
function inkBox(img: HTMLImageElement): Omit<LogoInk, "aspect"> | null {
  const side = 256;
  const k = Math.min(1, side / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(1, Math.round(img.naturalWidth * k));
  const h = Math.max(1, Math.round(img.naturalHeight * k));
  try {
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, w, h);
    const px = ctx.getImageData(0, 0, w, h).data;
    let x0 = w;
    let y0 = h;
    let x1 = -1;
    let y1 = -1;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++)
        if (px[(y * w + x) * 4 + 3]! > 8) {
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
    // Fully transparent: draw the whole image (there's nothing to trim to).
    if (x1 < 0) return FULL_IMAGE;
    return { x: x0 / w, y: y0 / h, w: (x1 + 1 - x0) / w, h: (y1 + 1 - y0) / h };
  } catch {
    return null;
  }
}

/**
 * The logo's visible box, read by loading it once (the render holds the frame with delayRender meanwhile). Null while
 * loading, and for no logo. A logo that fails to load counts as a square with no margins, so the render never hangs.
 */
function useLogoInk(src: string | null): LogoInk | null {
  const [state, setState] = useState<{ src: string; ink: LogoInk } | null>(null);
  useEffect(() => {
    if (!src) return;
    let done = false;
    const handle = delayRender("logo size");
    const finish = (ink: LogoInk) => {
      if (done) return;
      done = true;
      setState({ src, ink });
      continueRender(handle);
    };
    const img = new Image();
    img.onload = () => {
      if (!(img.naturalWidth > 0 && img.naturalHeight > 0)) return finish({ aspect: 1, ...FULL_IMAGE });
      const box = inkBox(img) ?? FULL_IMAGE;
      finish({ aspect: (box.w * img.naturalWidth) / (box.h * img.naturalHeight), ...box });
    };
    img.onerror = () => finish({ aspect: 1, ...FULL_IMAGE });
    img.src = src;
    return () => {
      if (!done) {
        done = true;
        continueRender(handle);
      }
    };
  }, [src]);
  return src && state?.src === src ? state.ink : null;
}

export function useStyle(): StyleContext {
  const c = useContext(Ctx);
  if (!c) throw new Error("caption style rendered outside StyleProvider");
  return c;
}

/** What is on screen this frame (the same function the timing test checks). */
export function useCaptions(): StyleState & { frame: FrameState } {
  const f = useCurrentFrame();
  const { id, timeline } = useStyle();
  return { ...styleState(timeline, CAPTION_STYLES[id].reveal, f), frame: frameState(timeline, f) };
}

/** Hold the first frame until the bundled fonts are loaded, so nothing is measured or drawn in a fallback font. */
export function useFontsReady(): boolean {
  const [ready, setReady] = useState(false);
  const [handle] = useState(() => delayRender("caption fonts"));
  useEffect(() => {
    fontsReady.then(() => {
      setReady(true);
      continueRender(handle);
    });
  }, [handle]);
  return ready;
}

const measurer = (font: FontFace, weight: number, letterSpacing = 0) => {
  const css = fontCss(font, weight);
  const cache = new Map<string, number>();
  return (text: string, fontSize: number) => {
    const key = `${fontSize}|${text}`;
    let w = cache.get(key);
    if (w == null) {
      w = measureText({ text, fontFamily: css.fontFamily, fontWeight: css.fontWeight, fontSize, letterSpacing: `${letterSpacing}px`, validateFontIsLoaded: true }).width;
      // Italic faces are measured upright by measureText; leave room for the slant.
      if (css.fontStyle === "italic") w *= 1.04;
      cache.set(key, w);
    }
    return w;
  };
};

/**
 * The title, fitted with real font metrics (title-fit.ts has the policy), for a block whose text may span
 * `width` px. Null when the title is off.
 */
export function useTitleFit(o: { font: FontFace; weight: number; width: number; sizes: number[]; upper?: boolean; letterSpacing?: number; balance?: boolean }): TitleFit | null {
  const { props, hasTitle } = useStyle();
  return useMemo(() => {
    if (!hasTitle) return null;
    const tx = (s: string) => (o.upper ? s.toUpperCase() : s);
    return fitTitle(tx(props.title!), props.shortTitle ? tx(props.shortTitle) : undefined, { maxWidth: o.width, sizes: o.sizes, balance: o.balance }, measurer(o.font, o.weight, o.letterSpacing));
    // `o` is a literal per style: its values never change between frames.
  }, [hasTitle, props.title, props.shortTitle, o.width]);
}

/** Left edge, top and width of the title block (layout.ts `titleBox`, under a top logo: `logoLayout`). */
export function useTitleBox(): { left: number; top: number; width: number } {
  const { left, right, top } = useStyle().regions.title;
  return { left, top, width: right - left };
}

/** Darken the top and bottom bands where text sits. Not text, so it may leave the safe zone; off in check mode. */
export const Scrims: React.FC<{ top?: number; bottom?: number }> = ({ top = 0.45, bottom = 0.55 }) => {
  const { props } = useStyle();
  if (props.noScrims) return null;
  return (
    <>
      <div style={{ position: "absolute", left: 0, right: 0, top: 0, height: 700, background: `linear-gradient(rgba(0,0,0,${top}), rgba(0,0,0,0))` }} />
      <div style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: 1000, background: `linear-gradient(rgba(0,0,0,0), rgba(0,0,0,${bottom}))` }} />
    </>
  );
};

/**
 * The church logo, slightly see-through: its visible part (transparent margins trimmed) drawn at exactly the rectangle
 * `logoLayout` gives it (the same aspect ratio, sized by the church's Logo size), where its Logo position says.
 */
export const Logo: React.FC = () => {
  const { props, regions } = useStyle();
  const r = regions.logo;
  if (!r) return null;
  // The image scaled so its visible box fills `r` exactly; its transparent margins fall outside and are clipped.
  const width = boxWidth(r) / r.ink.w;
  const height = (r.bottom - r.top) / r.ink.h;
  return (
    <div style={{ position: "absolute", left: r.left, top: r.top, width: boxWidth(r), height: r.bottom - r.top, overflow: "hidden", opacity: 0.85 }}>
      <Img src={props.brand!.logo!} style={{ position: "absolute", left: -r.ink.x * width, top: -r.ink.y * height, width, height, maxWidth: "none" }} />
    </div>
  );
};

/**
 * A spring that lands exactly on 1 once it is within 1e-3 of it (Pop's slowest spring takes about 1 s; see
 * motion.ts). Remotion's springs only approach 1, which would keep repainting a settled element by sub-pixel amounts;
 * motion.ts relies on this.
 */
export function settledSpring(o: Parameters<typeof spring>[0]): number {
  const v = spring(o);
  return o.frame > 0 && Math.abs(v - 1) < 1e-3 ? 1 : v;
}

/** Slide in at `from`, out at `to` (frames). 0..1 visibility. */
export function inOut(frame: number, from: number, to: number, fps: number): number {
  const a = settledSpring({ frame: frame - from, fps, config: SPRINGS.inOut });
  const b = settledSpring({ frame: frame - to, fps, config: SPRINGS.inOut });
  return Math.max(0, a - b);
}

/** The scripture prop's visibility (0..1) this frame, when it is shown as `display`. */
export function useScripture(display: "tag" | "card"): { reference: string; text?: string; v: number } | null {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const { props } = useStyle();
  const s = props.scripture;
  if (!s || s.display !== display || !nonBlank(s.reference)) return null;
  const v = inOut(frame, Math.round(s.startSeconds * fps), Math.round(s.endSeconds * fps), fps);
  return v > 0.001 ? { reference: s.reference, text: s.text, v } : null;
}

/** The scripture card: under the title (or at the top without one), any style. */
export const ScriptureCard: React.FC<{ font: FontFace }> = ({ font }) => {
  const { colors, font: pick } = useStyle();
  const sc = useScripture("card");
  if (!sc) return null;
  const f = pick(font);
  return (
    <div style={{ marginTop: 22, transform: `translateY(${(1 - sc.v) * -30}px) scale(${0.94 + 0.06 * sc.v})`, transformOrigin: "top left", opacity: sc.v }}>
      <div style={{ background: colors.scripture.background, borderRadius: 20, padding: "16px 30px 18px", boxShadow: "0 16px 40px rgba(0,0,0,0.45)" }}>
        <div style={{ ...fontCss(f, 700), fontSize: 28, letterSpacing: 4, color: colors.scriptureAccent }}>{sc.reference.toUpperCase()}</div>
        {nonBlank(sc.text) && <div style={{ ...fontCss(f, 500), fontSize: 36, lineHeight: 1.25, color: colors.scripture.text, marginTop: 6 }}>“{sc.text}”</div>}
      </div>
    </div>
  );
};

/** The scripture tag: a small pill in the lower-left corner of the safe zone, under the captions. */
export const ScriptureTag: React.FC<{ font: FontFace }> = ({ font }) => {
  const { colors, font: pick, regions } = useStyle();
  const sc = useScripture("tag");
  if (!sc) return null;
  const r = regions.tag;
  return (
    <div style={{ position: "absolute", left: r.left, top: r.top, width: boxWidth(r), height: r.bottom - r.top, display: "flex", alignItems: "flex-end", justifyContent: "flex-start" }}>
      <div style={{ opacity: sc.v, maxWidth: "100%", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "clip", background: colors.scripture.background, borderRadius: 10, padding: "8px 18px", ...fontCss(pick(font), 700), fontSize: 30, lineHeight: 1.2, color: colors.scripture.text }}>
        {sc.reference}
      </div>
    </div>
  );
};

/**
 * The top block every style shares: the logo, then the title (the style draws it) and the scripture card under it.
 * A top logo pushes the block down under it, never beside it. Without a title the card sits there on its own.
 */
export const TopBlock: React.FC<{ children?: React.ReactNode; cardFont: FontFace; align?: "stretch" | "center" }> = ({ children, cardFont, align = "stretch" }) => {
  const { left, top, width } = useTitleBox();
  return (
    <>
      <Logo />
      <div style={{ position: "absolute", top, left, width, display: "flex", flexDirection: "column", alignItems: align === "center" ? "center" : "stretch" }}>
        {children}
        <ScriptureCard font={cardFont} />
      </div>
    </>
  );
};

/** The lower-left stack (On air lower third), bottom-anchored just above the captions; the scripture tag, under them. */
export const LowerLeft: React.FC<{ children?: React.ReactNode; tagFont: FontFace }> = ({ children, tagFont }) => {
  const r = useStyle().regions.lowerLeft;
  return (
    <>
      <div style={{ position: "absolute", left: r.left, width: boxWidth(r), top: r.top, height: r.bottom - r.top, display: "flex", flexDirection: "column", justifyContent: "flex-end" }}>{children}</div>
      <ScriptureTag font={tagFont} />
    </>
  );
};

/** Rows of a caption line at a size that fits the caption region (2 rows), the same for every frame of the line. */
export function useCaptionLayout(line: TimedLine | null, o: { font: FontFace; weight: number; sizes: number[]; gap: number; padX?: number; upper?: boolean; maxLines?: number; slack?: number }) {
  const { font: pick, regions } = useStyle();
  // The caption region moves up or down with the tag; its width (all the layout uses) follows the placement.
  const font = pick(o.font);
  const maxWidth = boxWidth(regions.captions) - (o.slack ?? 0);
  return useMemo(() => {
    if (!line) return null;
    const measure = measurer(font, o.weight);
    const words = line.words.map((w) => (o.upper ? w.text.toUpperCase() : w.text));
    // `slack` leaves room for an active word that grows (scale) without crossing the region's edge.
    const lay = layoutCaption(words, { sizes: o.sizes, maxWidth, maxLines: o.maxLines ?? 2, gap: o.gap, padX: o.padX, measure });
    return { ...lay, font, words };
    // `o` is a literal per style.
  }, [line, font, maxWidth]);
}

/** The caption region, rows centred in it. `word(i)` draws one word (global index), hidden ones keep their place. */
export const CaptionRows: React.FC<{ line: TimedLine; rows: number[][]; rowGap: number; gap: number; word: (globalIndex: number, k: number) => React.ReactNode }> = ({ line, rows, rowGap, gap, word }) => {
  const r = useStyle().regions.captions;
  return (
    <div style={{ position: "absolute", left: r.left, top: r.top, width: boxWidth(r), height: r.bottom - r.top, display: "flex", flexDirection: "column", justifyContent: "center", alignItems: "center", gap: rowGap }}>
      {rows.map((row, ri) => (
        <div key={ri} style={{ display: "flex", gap, alignItems: "center", whiteSpace: "nowrap" }}>
          {row.map((k) => word(line.words[k]!.index, k))}
        </div>
      ))}
    </div>
  );
};

export const fadeIn = (frame: number, frames: number) => interpolate(frame, [0, frames], [0, 1], { extrapolateRight: "clamp" });

/** An outline colour: `rgb` as "r,g,b" (0..255) and its alpha. */
export interface OutlineInk {
  rgb: string;
  alpha: number;
}

/**
 * Text with an outline around the outside of the letters only: the one way caption text gets an outline
 * (remotion-captions.test.ts checks every style for lines inside letters).
 *
 * Fonts build letters from overlapping pieces (variable fonts, Montserrat, Inter and Playfair here, always do: the bowl of an
 * "a" crosses its stem). A stroke follows every piece, so a stroke painted over the fill draws thin lines inside the
 * letters where the pieces cross. Here the stroke is painted behind an opaque fill (`paint-order: stroke fill`), which
 * covers its inner half and every crossing; `width` is the part left showing outside the letter (the stroke is twice
 * that). A see-through fill would show the lines again, so `opacity` fades the letters and their outline together as
 * one picture (the outline's alpha is raised to match, so it reads exactly as `outline.alpha`), and the shadow is
 * drawn on its own layer underneath at full strength, as it was under see-through text.
 */
export const OutlinedText: React.FC<{
  children: string;
  /** An opaque CSS colour; see-through comes from `opacity`. */
  color: string;
  opacity?: number;
  outline: OutlineInk & { width: number };
  shadow?: string;
}> = ({ children, color, opacity = 1, outline, shadow }) => {
  const stroke = (a: number) => `${outline.width * 2}px rgba(${outline.rgb},${Math.min(1, a)})`;
  if (opacity >= 1) return <span style={{ color, WebkitTextStroke: stroke(outline.alpha), paintOrder: "stroke fill", textShadow: shadow }}>{children}</span>;
  return (
    <span style={{ display: "inline-grid" }}>
      {shadow && (
        // Transparent text still casts its shadow (with no stroke: WebKit drops the shadow of a transparent stroke).
        <span aria-hidden style={{ gridArea: "1 / 1", color: "transparent", textShadow: shadow }}>
          {children}
        </span>
      )}
      <span style={{ gridArea: "1 / 1", color, opacity, WebkitTextStroke: stroke(outline.alpha / opacity), paintOrder: "stroke fill" }}>{children}</span>
    </span>
  );
};
