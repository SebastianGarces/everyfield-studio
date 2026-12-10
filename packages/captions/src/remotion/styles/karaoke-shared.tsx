import type React from "react";
import { CaptionRows, OutlinedText, useCaptionLayout, useCaptions, useStyle } from "../common.tsx";
import { fontCss, FONTS } from "../fonts.ts";

/** Karaoke captions (both Karaoke styles): the phrase; the spoken word on a box; spoken words white, upcoming dimmed. */
export const KaraokeCaptions: React.FC = () => {
  const { colors } = useStyle();
  const st = useCaptions();
  const lay = useCaptionLayout(st.frame.line, { font: FONTS.Montserrat, weight: 800, sizes: [76, 70, 64, 58], gap: 14, padX: 14, slack: 40 });
  if (!lay || !st.frame.line || st.shown.length === 0) return null;
  return (
    <CaptionRows
      line={st.frame.line}
      rows={lay.rows}
      rowGap={6}
      gap={14}
      word={(i, k) => {
        const on = i === st.active;
        const past = st.active != null && i < st.active;
        return (
          <span
            key={i}
            style={{
              ...fontCss(lay.font, 800),
              fontSize: lay.fontSize,
              lineHeight: 1.15,
              padding: "2px 14px",
              borderRadius: 14,
              color: on ? colors.spokenBox.text : undefined,
              background: on ? colors.spokenBox.background : "transparent",
              transform: on ? "scale(1.04)" : undefined,
            }}
          >
            {on ? (
              lay.words[k]
            ) : (
              // Spoken words white, upcoming ones at 62%. A 5 px stroke behind the letters shows the same band as the
              // 2 px stroke over them did (measured in Chrome on a straight stem: 1.68 px against 1.66 px).
              <OutlinedText color="white" opacity={past ? 1 : 0.62} outline={{ width: 2.5, rgb: "0,0,0", alpha: 0.35 }} shadow="0 3px 10px rgba(0,0,0,0.85)">
                {lay.words[k]!}
              </OutlinedText>
            )}
          </span>
        );
      }}
    />
  );
};
