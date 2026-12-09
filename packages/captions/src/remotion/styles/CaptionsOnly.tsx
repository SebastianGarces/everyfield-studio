import type React from "react";
import { AbsoluteFill } from "remotion";
import { LowerLeft, Scrims, TopBlock } from "../common.tsx";
import { FONTS } from "../fonts.ts";
import { OnAirCaptions, TitleCard } from "./OnAir.tsx";

/**
 * Captions only (the default): On air's captions alone. No lower third ever; the top title (off by default) and the
 * scripture extra only when turned on.
 */
export const CaptionsOnly: React.FC = () => (
  <AbsoluteFill>
    <Scrims top={0.2} bottom={0.55} />
    <TopBlock cardFont={FONTS.Poppins}>
      <TitleCard />
    </TopBlock>
    <LowerLeft tagFont={FONTS.Poppins} />
    <OnAirCaptions />
  </AbsoluteFill>
);
