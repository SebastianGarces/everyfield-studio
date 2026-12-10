import type React from "react";
import { Freeze, useCurrentFrame } from "remotion";
import type { CaptionLayerProps, CaptionStyleId } from "../types.ts";
import { StyleProvider, useFontsReady } from "./common.tsx";
import { Bold } from "./styles/Bold.tsx";
import { CaptionsOnly } from "./styles/CaptionsOnly.tsx";
import { Clean } from "./styles/Clean.tsx";
import { Glow } from "./styles/Glow.tsx";
import { KaraokeBanner } from "./styles/KaraokeBanner.tsx";
import { OnAir } from "./styles/OnAir.tsx";
import { Pop } from "./styles/Pop.tsx";

/** Every style, by id. A new style is a component here plus an entry in CAPTION_STYLES (src/styles.ts). */
export const STYLE_COMPONENTS: Record<CaptionStyleId, React.FC> = { CaptionsOnly, KaraokeBanner, Bold, Pop, Clean, OnAir, Glow };

/**
 * A style as a transparent 1080x1920 layer: nothing is drawn until the bundled fonts are loaded. The render's
 * compositions (Root.tsx) and the web app's live preview (@remotion/player) both draw this component.
 */
export const CaptionLayer: React.FC<{ id: CaptionStyleId; props: CaptionLayerProps }> = ({ id, props }) => {
  const ready = useFontsReady();
  const frame = useCurrentFrame();
  const C = STYLE_COMPONENTS[id];
  const content = (
    <StyleProvider id={id} props={props}>
      {/* Any stroke at all, so the check also catches one drawn outside OutlinedText. */}
      {props.noOutlines && <style>{"* { -webkit-text-stroke-color: transparent !important; }"}</style>}
      {ready && <C />}
    </StyleProvider>
  );
  // Compressed render: this composition frame draws clip frame frameMap[frame].
  return props.frameMap ? <Freeze frame={props.frameMap[frame] ?? 0}>{content}</Freeze> : content;
};
