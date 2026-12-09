import type React from "react";
import { Composition } from "remotion";
import { CAPTION_STYLE_IDS, type CaptionLayerProps, type CaptionStyleId } from "../types.ts";
import { StyleProvider, useFontsReady } from "./common.tsx";
import { Bold } from "./styles/Bold.tsx";
import { Clean } from "./styles/Clean.tsx";
import { Glow } from "./styles/Glow.tsx";
import { CaptionsOnly } from "./styles/CaptionsOnly.tsx";
import { KaraokeBanner } from "./styles/KaraokeBanner.tsx";
import { OnAir } from "./styles/OnAir.tsx";
import { Pop } from "./styles/Pop.tsx";

/** Every style, by id. A new style is a component here plus an entry in CAPTION_STYLES (src/styles.ts). */
export const STYLE_COMPONENTS: Record<CaptionStyleId, React.FC> = { CaptionsOnly, KaraokeBanner, Bold, Pop, Clean, OnAir, Glow };

/** A style as a transparent 1080x1920 layer: nothing is drawn until the bundled fonts are loaded. */
const Layer: React.FC<{ id: CaptionStyleId; props: CaptionLayerProps }> = ({ id, props }) => {
  const ready = useFontsReady();
  const C = STYLE_COMPONENTS[id];
  return <StyleProvider id={id} props={props}>{ready && <C />}</StyleProvider>;
};

const EMPTY: CaptionLayerProps = { lines: [], fps: 30, durationSeconds: 1 };

export const Root: React.FC = () => (
  <>
    {CAPTION_STYLE_IDS.map((id) => (
      <Composition
        key={id}
        id={id}
        component={(props: Record<string, unknown>) => <Layer id={id} props={props as unknown as CaptionLayerProps} />}
        width={1080}
        height={1920}
        fps={30}
        durationInFrames={30}
        defaultProps={EMPTY as unknown as Record<string, unknown>}
        // The clip decides the frame rate and length: words land on round(t * source fps), as ffmpeg's frames do.
        calculateMetadata={({ props }) => {
          const p = props as unknown as CaptionLayerProps;
          return { fps: p.fps, durationInFrames: Math.max(1, Math.round(p.durationSeconds * p.fps)) };
        }}
      />
    ))}
  </>
);
