import type React from "react";
import { CaptionRows, useCaptionLayout, useCaptions, useStyle } from "../common.tsx";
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
              color: on ? colors.spokenBox.text : past ? "white" : "rgba(255,255,255,0.62)",
              background: on ? colors.spokenBox.background : "transparent",
              transform: on ? "scale(1.04)" : undefined,
              textShadow: on ? "none" : "0 3px 10px rgba(0,0,0,0.85)",
              WebkitTextStroke: on ? undefined : "2px rgba(0,0,0,0.35)",
            }}
          >
            {lay.words[k]}
          </span>
        );
      }}
    />
  );
};
