import type React from "react";
import { AbsoluteFill, useCurrentFrame } from "remotion";
import { CaptionRows, fadeIn, LowerLeft, OutlinedText, Scrims, TopBlock, useCaptionLayout, useCaptions, useStyle, useTitleBox, useTitleFit } from "../common.tsx";
import { fontCss, FONTS } from "../fonts.ts";

const glow = (c: string, k = 1) => `0 0 ${8 * k}px ${c}, 0 0 ${20 * k}px ${c}, 0 0 ${42 * k}px ${c}`;
const alpha = (c: string, pct: number) => `color-mix(in srgb, ${c} ${pct}%, transparent)`;

/** Title: dark glass-like card (main colour with a brand), accent border. Not blurred: a layer has nothing behind it. */
const GlassCard: React.FC = () => {
  const frame = useCurrentFrame();
  const { colors, font } = useStyle();
  const { width } = useTitleBox();
  const f = font(FONTS.Poppins);
  const fit = useTitleFit({ font: f, weight: 600, width: width - 100, sizes: [56, 50, 46, 42, 38] });
  if (!fit) return null;
  return (
    <div style={{ opacity: fadeIn(frame, 10), background: colors.titleBox.background, border: `2px solid ${colors.accent}`, borderRadius: 28, padding: "20px 46px 22px", textAlign: "center" }}>
      {fit.lines.map((l, i) => (
        <div key={i} style={{ ...fontCss(f, 600), fontSize: fit.fontSize, lineHeight: 1.2, color: colors.titleBox.text }}>{l}</div>
      ))}
    </div>
  );
};

/** Glow: pale phrase with a soft glow; the spoken word solid in the main colour, bolder and 12% larger (never re-wraps). */
export const Glow: React.FC = () => {
  const { colors } = useStyle();
  const st = useCaptions();
  const lay = useCaptionLayout(st.frame.line, { font: FONTS.Poppins, weight: 700, sizes: [72, 66, 60], gap: 34, slack: 70 });
  return (
    <AbsoluteFill>
      <Scrims top={0.3} bottom={0.65} />
      <TopBlock cardFont={FONTS.Poppins}>
        <GlassCard />
      </TopBlock>
      <LowerLeft tagFont={FONTS.Poppins} />
      {lay && st.frame.line && st.shown.length > 0 && (
        <CaptionRows
          line={st.frame.line}
          rows={lay.rows}
          rowGap={4}
          gap={34}
          word={(i, k) => {
            const on = i === st.active;
            return (
              <span
                key={i}
                style={{
                  display: "inline-block",
                  ...fontCss(lay.font, 700),
                  fontSize: lay.fontSize,
                  lineHeight: 1.2,
                  transform: on ? "scale(1.12)" : "none",
                }}
              >
                <OutlinedText
                  color={on ? colors.spokenText : "rgb(236,232,255)"}
                  opacity={on ? 1 : 0.9}
                  outline={{ width: 1.5, rgb: "10,6,24", alpha: 0.7 }}
                  shadow={on ? `0 0 4px rgba(0,0,0,0.9), 0 3px 10px rgba(0,0,0,0.8), ${glow(alpha(colors.spokenText, 70), 0.8)}` : `0 3px 10px rgba(0,0,0,0.8), ${glow("rgba(140,110,255,0.35)", 0.5)}`}
                >
                  {lay.words[k]!}
                </OutlinedText>
              </span>
            );
          }}
        />
      )}
    </AbsoluteFill>
  );
};
