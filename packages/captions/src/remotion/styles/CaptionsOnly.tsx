import type React from "react";
import { AbsoluteFill } from "remotion";
import { LowerLeft, Scrims, TopBlock, useStyle } from "../common.tsx";
import { FONTS } from "../fonts.ts";
import { OnAirCaptions, TitleCard } from "./OnAir.tsx";

/**
 * Captions only (the default): On air's captions alone. No lower third ever; the top title (off by default) and the
 * scripture extra only when turned on.
 */
export const CaptionsOnly: React.FC = () => {
  const { hasTitle, hasLogo, props } = useStyle();
  // Nothing at the top (no title, logo or scripture card): no top scrim either.
  const topText = hasTitle || hasLogo || props.scripture?.display === "card";
  return (
  <AbsoluteFill>
    <Scrims top={topText ? 0.2 : 0} bottom={0.55} />
    <TopBlock cardFont={FONTS.Poppins}>
      <TitleCard />
    </TopBlock>
    <LowerLeft tagFont={FONTS.Poppins} />
    <OnAirCaptions />
  </AbsoluteFill>
  );
};
