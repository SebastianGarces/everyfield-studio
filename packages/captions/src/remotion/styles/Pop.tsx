import { measureText } from "@remotion/layout-utils";
import type React from "react";
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "remotion";
import { boxWidth } from "../../layout.ts";
import { popWordFrames, SPRINGS } from "../../motion.ts";
import { LowerLeft, OutlinedText, Scrims, settledSpring, TopBlock, useCaptions, useStyle, useTitleBox, useTitleFit } from "../common.tsx";
import { fontCss, FONTS } from "../fonts.ts";

/** Title (off by default): a pill in the main colour (white by default) that springs in. */
const Pill: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const { colors, font } = useStyle();
  const { width } = useTitleBox();
  const f = font(FONTS.Poppins);
  const fit = useTitleFit({ font: f, weight: 700, width: width - 100, sizes: [60, 54, 48, 42, 38] });
  if (!fit) return null;
  const s = settledSpring({ frame, fps, config: SPRINGS.popTitle });
  return (
    <div style={{ transform: `scale(${0.8 + 0.2 * s})`, transformOrigin: "top center", opacity: s, background: colors.titleBox.background, borderRadius: fit.lines.length > 1 ? 44 : 999, padding: "22px 50px", boxShadow: "0 10px 40px rgba(0,0,0,0.35)", textAlign: "center" }}>
      {fit.lines.map((l, i) => (
        <div key={i} style={{ ...fontCss(f, 700), fontSize: fit.fontSize, lineHeight: 1.2, color: colors.titleBox.text }}>{l}</div>
      ))}
    </div>
  );
};

const POP_SIZES = [170, 150, 130, 112, 96, 84, 72, 62];

/** Pop: one large white word at a time, springing in (70% -> 100%) from the word's start frame. */
export const Pop: React.FC = () => {
  const { fps } = useVideoConfig();
  const { timeline, colors, font, regions } = useStyle();
  const st = useCaptions();
  const f = font(FONTS.Montserrat);
  const css = fontCss(f, 900);
  const word = st.active == null ? null : timeline.words[st.active]!.text;
  const since = st.frame.sinceActive;
  const s = since >= popWordFrames(fps) ? 1 : settledSpring({ frame: since, fps, config: SPRINGS.popWord });
  const r = regions.captions;
  // Long words shrink to fit one line, with room for the tilt.
  const fontSize = word ? (POP_SIZES.find((size) => measureText({ text: word, fontFamily: css.fontFamily, fontWeight: css.fontWeight, fontSize: size, validateFontIsLoaded: true }).width <= boxWidth(r) - 60) ?? POP_SIZES.at(-1)!) : 0;
  return (
    <AbsoluteFill>
      <Scrims top={0.25} bottom={0.45} />
      <TopBlock cardFont={FONTS.Poppins} align="center">
        <Pill />
      </TopBlock>
      <LowerLeft tagFont={FONTS.Poppins} />
      {word && (
        <div style={{ position: "absolute", left: r.left, top: r.top, width: boxWidth(r), height: r.bottom - r.top, display: "flex", alignItems: "center", justifyContent: "center" }}>
          <div style={{ ...css, fontSize, lineHeight: 1.1, transform: `scale(${0.7 + 0.3 * s}) rotate(${(1 - s) * -4}deg)`, whiteSpace: "nowrap" }}>
            <OutlinedText color="white" outline={{ width: 1.5, rgb: "0,0,0", alpha: 0.5 }} shadow={`0 6px 0 ${colors.spokenBox.background}, 0 10px 30px rgba(0,0,0,0.6)`}>
              {word}
            </OutlinedText>
          </div>
        </div>
      )}
    </AbsoluteFill>
  );
};
