import { measureText } from "@remotion/layout-utils";
import type React from "react";
import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { continueRender, delayRender, Img, interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { type ResolvedColors, resolveColors } from "../brand.ts";
import { type Box, boxWidth, layoutCaption, REGIONS, regionsFor, titleBox } from "../layout.ts";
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
  regions: { lowerLeft: Box; captions: Box; tag: Box; title: { left: number; right: number } };
  /** The church's font, or the style's own `fallback`. */
  font: (fallback: FontFace) => FontFace;
}

const Ctx = createContext<StyleContext | null>(null);

export const StyleProvider: React.FC<{ id: CaptionStyleId; props: CaptionLayerProps; children: React.ReactNode }> = ({ id, props, children }) => {
  const value = useMemo<StyleContext>(
    () => ({
      id,
      props,
      timeline: buildTimeline(props.lines, props.fps),
      colors: resolveColors(id, props.brand),
      hasLogo: nonBlank(props.brand?.logo),
      hasTitle: titleShown(id, props),
      regions: {
        ...regionsFor(props.scripture?.display === "tag" && nonBlank(props.scripture.reference), props.placement),
        title: titleBox(nonBlank(props.brand?.logo), props.placement),
      },
      font: (fallback) => (props.brand?.font ? FONTS[props.brand.font] : fallback),
    }),
    [id, props],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
};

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

/** Left edge and width of the title block (layout.ts `titleBox`: centred on the frame, or clear of the buttons). */
export function useTitleBox(): { left: number; width: number } {
  const { left, right } = useStyle().regions.title;
  return { left, width: right - left };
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

/** The church logo: top-left, small, slightly see-through (spec). The title sits to its right. */
export const Logo: React.FC = () => {
  const { props, hasLogo } = useStyle();
  if (!hasLogo) return null;
  const r = REGIONS.logo;
  return (
    <div style={{ position: "absolute", left: r.left, top: r.top, width: boxWidth(r), height: r.bottom - r.top, display: "flex", alignItems: "flex-start", justifyContent: "flex-start" }}>
      <Img src={props.brand!.logo!} style={{ maxWidth: "100%", maxHeight: "100%", objectFit: "contain", opacity: 0.85 }} />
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
 * The top block every style shares: title (the style draws it) and the scripture card under it, right of the logo.
 * Without a title the card sits at the top on its own.
 */
export const TopBlock: React.FC<{ children?: React.ReactNode; cardFont: FontFace; align?: "stretch" | "center" }> = ({ children, cardFont, align = "stretch" }) => {
  const { left, width } = useTitleBox();
  return (
    <>
      <Logo />
      <div style={{ position: "absolute", top: REGIONS.title.top, left, width, display: "flex", flexDirection: "column", alignItems: align === "center" ? "center" : "stretch" }}>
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
