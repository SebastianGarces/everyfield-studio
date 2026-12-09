import type React from "react";
import { AbsoluteFill, interpolate, useCurrentFrame } from "remotion";
import { CaptionRows, fadeIn, LowerLeft, Scrims, TopBlock, useCaptionLayout, useCaptions, useStyle, useTitleBox, useTitleFit } from "../common.tsx";
import { fontCss, FONTS } from "../fonts.ts";

/**
 * Title: serif italic on a dark card (main colour with a brand), lines balanced. The demo's card was frosted
 * (backdrop blur); a transparent layer has nothing behind it to blur, so the card is solid.
 */
const Headline: React.FC = () => {
  const frame = useCurrentFrame();
  const { colors, font } = useStyle();
  const { width } = useTitleBox();
  const f = font(FONTS.Playfair);
  const fit = useTitleFit({ font: f, weight: 500, width: width - 80, sizes: [68, 62, 56, 50, 46], balance: true });
  if (!fit) return null;
  return (
    <div style={{ opacity: fadeIn(frame, 12), background: colors.titleBox.background, borderRadius: 26, padding: "24px 40px 22px", textAlign: "center", boxShadow: "0 12px 40px rgba(0,0,0,0.45)" }}>
      {fit.lines.map((l, i) => (
        <div key={i} style={{ ...fontCss(f, 500), fontSize: fit.fontSize, lineHeight: 1.2, color: colors.titleBox.text }}>{l}</div>
      ))}
      <div style={{ width: 70, height: 3, borderRadius: 2, background: colors.accent, margin: "14px auto 0" }} />
    </div>
  );
};

/** Clean: plain white captions with a soft shadow, no highlight, revealed a word at a time with a soft fade. */
export const Clean: React.FC = () => {
  const frame = useCurrentFrame();
  const { timeline } = useStyle();
  const st = useCaptions();
  const lay = useCaptionLayout(st.frame.line, { font: FONTS.Inter, weight: 600, sizes: [66, 60, 56], gap: 16 });
  const shown = new Set(st.shown);
  return (
    <AbsoluteFill>
      <Scrims top={0.35} bottom={0.5} />
      <TopBlock cardFont={FONTS.Inter}>
        <Headline />
      </TopBlock>
      <LowerLeft tagFont={FONTS.Inter} />
      {lay && st.frame.line && st.shown.length > 0 && (
        <CaptionRows
          line={st.frame.line}
          rows={lay.rows}
          rowGap={4}
          gap={16}
          word={(i, k) => {
            // 70% -> 100% from its start frame: visible ON the start frame, never before.
            const o = shown.has(i) ? interpolate(frame - timeline.words[i]!.startFrame, [0, 3], [0.7, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" }) : 0;
            return (
              <span key={i} style={{ ...fontCss(lay.font, 600), fontSize: lay.fontSize, lineHeight: 1.25, color: "white", opacity: o, textShadow: "0 2px 4px rgba(0,0,0,0.9), 0 2px 16px rgba(0,0,0,0.75)" }}>
                {lay.words[k]}
              </span>
            );
          }}
        />
      )}
    </AbsoluteFill>
  );
};
