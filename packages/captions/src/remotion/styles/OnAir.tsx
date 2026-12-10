import type React from "react";
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "remotion";
import { CaptionRows, fadeIn, inOut, LowerLeft, OutlinedText, Scrims, TopBlock, useCaptionLayout, useCaptions, useStyle, useTitleBox, useTitleFit } from "../common.tsx";
import { LOWER_THIRD_SECONDS } from "../../styles.ts";
import { fontCss, FONTS } from "../fonts.ts";

export const TitleCard: React.FC = () => {
  const frame = useCurrentFrame();
  const { colors, font } = useStyle();
  const { width } = useTitleBox();
  const f = font(FONTS.Poppins);
  const fit = useTitleFit({ font: f, weight: 700, width: width - 80, sizes: [58, 52, 46, 42, 38] });
  if (!fit) return null;
  return (
    <div style={{ opacity: fadeIn(frame, 8), background: colors.titleBox.background, borderLeft: `10px solid ${colors.accent}`, borderRadius: 12, padding: "20px 44px 20px 34px", textAlign: "center" }}>
      {fit.lines.map((l, i) => (
        <div key={i} style={{ ...fontCss(f, 700), fontSize: fit.fontSize, lineHeight: 1.2, color: colors.titleBox.text }}>{l}</div>
      ))}
    </div>
  );
};

/**
 * Lower third: the speaker's name block (main colour) over the church name. No speaker: the name line is hidden,
 * never a placeholder; the church line still shows when the brand has a name.
 */
const LowerThird: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const { props, colors, font } = useStyle();
  const f = font(FONTS.Poppins);
  const speaker = props.speaker?.trim();
  const org = props.brand?.name?.trim();
  if (!speaker && !org) return null;
  const v = inOut(frame, Math.round(LOWER_THIRD_SECONDS.from * fps), Math.round(LOWER_THIRD_SECONDS.to * fps), fps);
  if (v <= 0.001) return null;
  return (
    // Slides in from the left edge of the safe zone (clipped there), so nothing is ever drawn outside it.
    <div style={{ overflow: "hidden", alignSelf: "flex-start" }}>
      <div style={{ transform: `translateX(${(1 - v) * -110}%)`, opacity: v }}>
        {speaker && <div style={{ background: colors.nameBlock.background, padding: "16px 30px 12px", borderRadius: org ? "12px 12px 0 0" : 12, ...fontCss(f, 700), fontSize: 46, color: colors.nameBlock.text }}>{speaker}</div>}
        {org && <div style={{ background: "#f4f4f6", padding: "8px 30px", borderRadius: speaker ? "0 0 12px 12px" : 12, ...fontCss(f, 600), fontSize: 30, color: "#1a1033" }}>{org}</div>}
      </div>
    </div>
  );
};

/** On air's captions: the whole phrase, white, the spoken word in the main colour (yellow by default). */
export const OnAirCaptions: React.FC = () => {
  const { colors } = useStyle();
  const st = useCaptions();
  const lay = useCaptionLayout(st.frame.line, { font: FONTS.Poppins, weight: 700, sizes: [70, 64, 58], gap: 18 });
  if (!lay || !st.frame.line || st.shown.length === 0) return null;
  return (
    <CaptionRows
      line={st.frame.line}
      rows={lay.rows}
      rowGap={4}
      gap={18}
      word={(i, k) => (
        <span key={i} style={{ ...fontCss(lay.font, 700), fontSize: lay.fontSize, lineHeight: 1.2 }}>
          <OutlinedText color={i === st.active ? colors.spokenText : "white"} outline={{ width: 2.5, rgb: "0,0,0", alpha: 0.85 }} shadow="0 4px 14px rgba(0,0,0,0.85)">
            {lay.words[k]!}
          </OutlinedText>
        </span>
      )}
    />
  );
};

/** On air: the captions, a lower third, and a title card. */
export const OnAir: React.FC = () => (
  <AbsoluteFill>
    <Scrims top={0.35} bottom={0.6} />
    <TopBlock cardFont={FONTS.Poppins}>
      <TitleCard />
    </TopBlock>
    <LowerLeft tagFont={FONTS.Poppins}>
      <LowerThird />
    </LowerLeft>
    <OnAirCaptions />
  </AbsoluteFill>
);
