import { CaptionLayer } from "@studio/captions/layer";
import type { CaptionLine, CaptionPreview } from "@studio/shared";
import { Player, type PlayerRef } from "@remotion/player";
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef } from "react";
import { AbsoluteFill, Html5Video } from "remotion";
import { savedLookProps } from "./caption-player";

/**
 * The caption editor's frame: the clip without captions under the same Remotion layer the render draws, in the
 * clip's own style and placement, with the lines as typed (so the frame shows an edit before it is saved). The
 * editor drives it (seek to a line, play, pause) and follows its clock. Browser only: load it with
 * `LazyCaptionStudioPlayer` from `style-player.tsx`.
 */
export interface StudioPlayerHandle {
  /** Seek to `seconds` from the clip start. */
  seek: (seconds: number) => void;
  play: () => void;
  pause: () => void;
}

const Composition: React.FC<{ src: string; style: React.ComponentProps<typeof CaptionLayer>["id"]; layer: React.ComponentProps<typeof CaptionLayer>["props"] }> = ({
  src,
  style,
  layer,
}) => (
  <AbsoluteFill style={{ background: "#000" }}>
    <Html5Video src={src} style={{ width: "100%", height: "100%", objectFit: "cover" }} pauseWhenBuffering={false} />
    <CaptionLayer id={style} props={layer} />
  </AbsoluteFill>
);

const CaptionStudioPlayer = forwardRef<
  StudioPlayerHandle,
  {
    preview: CaptionPreview;
    /** The clip's lines with the editor's text in them. */
    lines: CaptionLine[];
    /** Where to open, in seconds from the clip start. */
    start: number;
    onTime: (seconds: number) => void;
    onPlaying: (playing: boolean) => void;
    label: string;
  }
>(function CaptionStudioPlayer({ preview, lines, start, onTime, onPlaying, label }, ref) {
  const player = useRef<PlayerRef>(null);
  const fps = preview.fps;
  const durationInFrames = Math.max(1, Math.round(preview.durationSeconds * fps));
  const { style, props } = useMemo(() => savedLookProps(preview, lines), [preview, lines]);
  const toFrame = (s: number) => Math.min(durationInFrames - 1, Math.max(0, Math.round(s * fps)));

  useImperativeHandle(ref, () => ({
    seek: (s) => player.current?.seekTo(toFrame(s)),
    play: () => player.current?.play(),
    pause: () => player.current?.pause(),
  }));

  // Keep the latest callbacks without re-subscribing on every render.
  const cb = useRef({ onTime, onPlaying });
  cb.current = { onTime, onPlaying };
  useEffect(() => {
    const p = player.current;
    if (!p) return;
    const frame = (e: { detail: { frame: number } }) => cb.current.onTime(e.detail.frame / fps);
    const play = () => cb.current.onPlaying(true);
    const pause = () => cb.current.onPlaying(false);
    p.addEventListener("frameupdate", frame);
    p.addEventListener("seeked", frame);
    p.addEventListener("play", play);
    p.addEventListener("pause", pause);
    return () => {
      p.removeEventListener("frameupdate", frame);
      p.removeEventListener("seeked", frame);
      p.removeEventListener("play", play);
      p.removeEventListener("pause", pause);
    };
  }, [fps]);

  return (
    <Player
      ref={player}
      component={Composition}
      inputProps={{ src: preview.plainUrl, style, layer: props }}
      compositionWidth={1080}
      compositionHeight={1920}
      durationInFrames={durationInFrames}
      fps={fps}
      initialFrame={toFrame(start)}
      loop
      clickToPlay={false}
      acknowledgeRemotionLicense
      style={{ width: "100%", height: "100%" }}
      aria-label={label}
    />
  );
});

export default CaptionStudioPlayer;
