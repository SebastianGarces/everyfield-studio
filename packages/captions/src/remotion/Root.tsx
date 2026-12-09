import { Composition } from "remotion";
import { CAPTION_STYLE_IDS, type CaptionLayerProps } from "../types.ts";
import { CaptionLayer } from "./layer.tsx";

const EMPTY: CaptionLayerProps = { lines: [], fps: 30, durationSeconds: 1 };

export const Root: React.FC = () => (
  <>
    {CAPTION_STYLE_IDS.map((id) => (
      <Composition
        key={id}
        id={id}
        component={(props: Record<string, unknown>) => <CaptionLayer id={id} props={props as unknown as CaptionLayerProps} />}
        width={1080}
        height={1920}
        fps={30}
        durationInFrames={30}
        defaultProps={EMPTY as unknown as Record<string, unknown>}
        // The clip decides the frame rate and length: words land on round(t * source fps), as ffmpeg's frames do.
        calculateMetadata={({ props }) => {
          const p = props as unknown as CaptionLayerProps;
          // Always the clip's full length: Remotion clamps a Freeze frame to it. A frameMap render draws frames 0..U-1.
          return { fps: p.fps, durationInFrames: Math.max(1, Math.round(p.durationSeconds * p.fps)) };
        }}
      />
    ))}
  </>
);
