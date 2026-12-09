import type React from "react";
import { AbsoluteFill, interpolate, useCurrentFrame } from "remotion";
import { CaptionRows, fadeIn, LowerLeft, Scrims, TopBlock, useCaptionLayout, useCaptions, useStyle, useTitleBox, useTitleFit } from "../common.tsx";
import { fontCss, FONTS } from "../fonts.ts";

/** Title (off by default): chunky all-caps hook on a tilted block in the main colour. */
const Hook: React.FC = () => {
  const frame = useCurrentFrame();
  const { colors, font } = useStyle();
  const { width } = useTitleBox();
  const f = font(FONTS.Anton);
  // Room for the tilt and the hard shadow.
  const fit = useTitleFit({ font: f, weight: 400, width: width - 90, sizes: [96, 86, 76, 68, 60, 54], upper: true, letterSpacing: 1 });
  if (!fit) return null;
  // Rises into place from below (never above the safe zone's top edge).
  const y = interpolate(frame, [0, 8], [24, 0], { extrapolateRight: "clamp" });
  return (
    <div style={{ display: "flex", justifyContent: "center", transform: `translateY(${y}px) rotate(-2deg)`, opacity: fadeIn(frame, 6), marginTop: 12 }}>
      <div style={{ background: colors.titleBox.background, padding: "14px 30px 10px", boxShadow: "10px 10px 0 #111", textAlign: "center" }}>
        {fit.lines.map((l, i) => (
          <div key={i} style={{ ...fontCss(f, 400), fontSize: fit.fontSize, lineHeight: 1.08, color: colors.titleBox.text, letterSpacing: 1 }}>{l}</div>
        ))}
      </div>
    </div>
  );
};

/** Bold all-caps: heavy outline, revealed a word at a time like today's captions; the spoken word in the main colour. */
export const Bold: React.FC = () => {
  const { colors } = useStyle();
  const st = useCaptions();
  const lay = useCaptionLayout(st.frame.line, { font: FONTS.Anton, weight: 400, sizes: [118, 106, 96, 88], gap: 22, upper: true, slack: 28 });
  const shown = new Set(st.shown);
  return (
    <AbsoluteFill>
      <Scrims top={0.2} bottom={0.35} />
      <TopBlock cardFont={FONTS.Inter}>
        <Hook />
      </TopBlock>
      <LowerLeft tagFont={FONTS.Inter} />
      {lay && st.frame.line && st.shown.length > 0 && (
        <CaptionRows
          line={st.frame.line}
          rows={lay.rows}
          rowGap={0}
          gap={22}
          word={(i, k) => (
            <span
              key={i}
              style={{
                ...fontCss(lay.font, 400),
                fontSize: lay.fontSize,
                lineHeight: 1.08,
                // Not yet spoken: laid out but not drawn, so the line keeps its place as it grows (as today).
                visibility: shown.has(i) ? "visible" : "hidden",
                color: i === st.active ? colors.spokenText : "white",
                WebkitTextStroke: `${Math.round(lay.fontSize * 0.12)}px #000`,
                paintOrder: "stroke fill",
                textShadow: "0 8px 0 rgba(0,0,0,0.55)",
              }}
            >
              {lay.words[k]}
            </span>
          )}
        />
      )}
    </AbsoluteFill>
  );
};
