import { captionLook, type CaptionLayerProps, type LookInputs } from "@studio/captions";
import { CaptionLayer } from "@studio/captions/layer";
import type { CaptionPlacement, CaptionPreview, CaptionStyleId, ClipLook } from "@studio/shared";
import { Player, type PlayerRef } from "@remotion/player";
import { useEffect, useMemo, useRef } from "react";
import { AbsoluteFill, Html5Video } from "remotion";

/**
 * One caption style playing on the pastor's own clip, live in the browser: the clip without captions under the same
 * Remotion layer the render draws (`@studio/captions/layer`), so a change shows at once with no render. Loaded only in
 * the browser (the fonts load on import): use `LazyStylePlayer` from `style-player.tsx`.
 */

export interface PreviewLook {
  style: CaptionStyleId;
  showTitle: boolean | null;
  /** Centred or clear of the app buttons, as the clip will have it (the picker's choice, or Branding's unsaved one). */
  placement: CaptionPlacement;
  scripture: LookInputs["scripture"];
  /** The logo's position and size as the clip will have them (the clip's own, or Branding's unsaved choice). */
  logo: ClipLook["logo"];
  /** The spoken word's highlight ("main" or a hex) as the clip will have it: the clip's own, or Branding's unsaved one. */
  highlight: string | null;
  /** Unsaved branding from Settings > Branding; omitted uses the church's saved branding. */
  brand?: Partial<LookInputs["brand"]>;
  /** Unsaved speaker names (the sermon's in the picker, the church's in Branding); omitted uses the saved ones. */
  sermonSpeaker?: string | null;
  churchSpeaker?: string | null;
}

/** The props the render would draw for this look on this clip. */
export function previewProps(p: CaptionPreview, look: PreviewLook): { style: CaptionStyleId; props: CaptionLayerProps } {
  return layerProps(p, {
    clipStyle: look.style,
    clipShowTitle: look.showTitle,
    clipPlacement: look.placement,
    clipLogo: look.logo,
    clipHighlight: look.highlight,
    scripture: look.scripture,
    sermonSpeaker: look.sermonSpeaker !== undefined ? look.sermonSpeaker : p.sermonSpeaker,
    churchSpeaker: look.churchSpeaker !== undefined ? look.churchSpeaker : p.churchSpeaker,
    brand: look.brand,
  });
}

/**
 * The props the clip's next render draws with these lines: its saved look (`p.look`, null style and placement
 * following the church's, as in reel-render) and the saved branding. The caption editor plays this.
 */
export function savedLookProps(p: CaptionPreview, lines: CaptionPreview["lines"]): { style: CaptionStyleId; props: CaptionLayerProps } {
  return layerProps(
    { ...p, lines },
    { clipStyle: p.look.style, clipShowTitle: p.look.showTitle, clipPlacement: p.look.placement, clipLogo: p.look.logo, clipHighlight: p.look.highlight, scripture: p.look.scripture, sermonSpeaker: p.sermonSpeaker, churchSpeaker: p.churchSpeaker },
  );
}

function layerProps(
  p: CaptionPreview,
  c: Pick<LookInputs, "clipStyle" | "clipShowTitle" | "clipPlacement" | "clipLogo" | "clipHighlight" | "scripture" | "sermonSpeaker" | "churchSpeaker"> & { brand?: Partial<LookInputs["brand"]> },
): { style: CaptionStyleId; props: CaptionLayerProps } {
  const b = p.branding;
  const { style, props } = captionLook({
    clipStyle: c.clipStyle,
    clipShowTitle: c.clipShowTitle,
    churchStyle: b.captionStyle,
    churchShowTitle: b.captionShowTitle,
    clipPlacement: c.clipPlacement,
    churchPlacement: b.captionPlacement,
    clipLogo: c.clipLogo,
    churchLogo: { position: b.logoPosition, size: b.logoSize },
    clipHighlight: c.clipHighlight,
    churchHighlight: b.highlightColor,
    scripture: c.scripture,
    lines: p.lines,
    title: p.title,
    shortTitle: p.shortTitle,
    durationSeconds: p.durationSeconds,
    sermonSpeaker: c.sermonSpeaker,
    churchSpeaker: c.churchSpeaker,
    brand: { name: b.churchName, colors: b.colors, font: b.font, logo: b.logoUrl, logoOn: b.logoOn, ...c.brand },
  });
  return { style, props: { ...props, fps: p.fps, durationSeconds: p.durationSeconds } };
}

const Composition: React.FC<{ src: string; style: CaptionStyleId; layer: CaptionLayerProps }> = ({ src, style, layer }) => (
  <AbsoluteFill style={{ background: "#000" }}>
    <Html5Video src={src} style={{ width: "100%", height: "100%", objectFit: "cover" }} pauseWhenBuffering={false} />
    <CaptionLayer id={style} props={layer} />
  </AbsoluteFill>
);

export default function StylePlayer({
  preview,
  look,
  playing,
  controls = false,
  label,
}: {
  preview: CaptionPreview;
  look: PreviewLook;
  /** Play (looping) or hold a still frame. Off-screen tiles hold still. */
  playing: boolean;
  /** Controls (play, scrub, sound). The sound starts muted: browsers block autoplay with sound. */
  controls?: boolean;
  label: string;
}) {
  const ref = useRef<PlayerRef>(null);
  const { style, props } = useMemo(() => previewProps(preview, look), [preview, look]);
  const durationInFrames = Math.max(1, Math.round(preview.durationSeconds * preview.fps));
  // A held tile shows a moment with captions on screen, not the black first frame.
  const still = Math.min(durationInFrames - 1, Math.round(Math.min(3, preview.durationSeconds / 3) * preview.fps));

  useEffect(() => {
    const p = ref.current;
    if (!p) return;
    if (playing) p.play();
    else {
      p.pause();
      p.seekTo(still);
    }
  }, [playing, still]);

  return (
    <Player
      ref={ref}
      component={Composition}
      inputProps={{ src: preview.plainUrl, style, layer: props }}
      initiallyMuted
      compositionWidth={1080}
      compositionHeight={1920}
      durationInFrames={durationInFrames}
      fps={preview.fps}
      initialFrame={still}
      loop
      controls={controls}
      clickToPlay={controls}
      spaceKeyToPlayOrPause={controls}
      acknowledgeRemotionLicense
      style={{ width: "100%", height: "100%" }}
      aria-label={label}
    />
  );
}
