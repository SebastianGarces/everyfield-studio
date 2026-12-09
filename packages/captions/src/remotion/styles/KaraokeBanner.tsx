import type React from "react";
import { AbsoluteFill, interpolate, useCurrentFrame } from "remotion";
import { LowerLeft, Scrims, TopBlock, useStyle, useTitleBox, useTitleFit } from "../common.tsx";
import { fontCss, FONTS } from "../fonts.ts";
import { KaraokeCaptions } from "./karaoke-shared.tsx";

/** The title in a wide banner in the main colour that slides in. Kept inside the safe zone, so it is a wide card. */
const Banner: React.FC = () => {
  const frame = useCurrentFrame();
  const { colors, font } = useStyle();
  const { width } = useTitleBox();
  const f = font(FONTS.Poppins);
  const fit = useTitleFit({ font: f, weight: 700, width: width - 80, sizes: [64, 58, 52, 46, 40] });
  if (!fit) return null;
  const x = interpolate(frame, [0, 10], [-1000, 0], { extrapolateRight: "clamp", easing: (t) => 1 - (1 - t) ** 3 });
  return (
    <div style={{ transform: `translateX(${x}px)`, background: colors.titleBox.background, padding: "24px 40px", borderRadius: 10, textAlign: "center", boxShadow: "0 10px 30px rgba(0,0,0,0.35)" }}>
      {fit.lines.map((l, i) => (
        <div key={i} style={{ ...fontCss(f, 700), fontSize: fit.fontSize, lineHeight: 1.18, color: colors.titleBox.text }}>{l}</div>
      ))}
    </div>
  );
};

/** Karaoke + banner: the phrase with the spoken word on a box, the title in a banner. Banner off (showTitle false): plain Karaoke. */
export const KaraokeBanner: React.FC = () => (
  <AbsoluteFill>
    <Scrims top={0.25} bottom={0.6} />
    <TopBlock cardFont={FONTS.Poppins}>
      <Banner />
    </TopBlock>
    <LowerLeft tagFont={FONTS.Poppins} />
    <KaraokeCaptions />
  </AbsoluteFill>
);
