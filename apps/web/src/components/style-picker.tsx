import { CAPTION_STYLES } from "@studio/captions";
import { BRANDING_RULES, CAPTION_STYLE_IDS, DEFAULT_CAPTION_PLACEMENT, isClipOnlyStyle, type CaptionPlacement, type CaptionPreview, type CaptionStyleId, type ClipSummary, type ScriptureDisplay, type SermonDetail } from "@studio/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { captionPreviewQuery, saveClipLook } from "../lib/api";
import type { PreviewLook } from "./caption-player";
import { ErrorNote, useRefresh } from "./publishing";
import { PLACEMENT_OPTIONS, placementNote, Segmented } from "./segmented";
import { LazyStylePlayer } from "./style-player";

/**
 * Caption style (spec criteria 1–4): all 7 styles playing on this clip with the church's branding, the church default
 * marked. Tapping one previews it at once (drawn live in the browser; nothing renders until Save). Top title and
 * scripture apply to every style shown. Use for this clip only, or Set as church default.
 */
export function StylePicker({ clip, sermon, onSaved }: { clip: ClipSummary; sermon: SermonDetail; onSaved: () => void }) {
  const preview = useQuery(captionPreviewQuery(clip.id, clip.captionRevision));
  if (preview.error) return <ErrorNote error={preview.error} />;
  if (!preview.data) {
    return (
      <div className="grid gap-6 lg:grid-cols-[auto_minmax(0,1fr)]" aria-busy="true">
        <div className="shimmer mx-auto hidden aspect-[9/16] h-[min(68vh,640px)] rounded-2xl bg-surface lg:block" />
        <p className="note-muted h-fit">Loading the styles on this clip…</p>
      </div>
    );
  }
  return <Picker key={`${clip.id}-${clip.captionRevision}`} clip={clip} sermon={sermon} preview={preview.data} onSaved={onSaved} />;
}

const SCRIPTURE_OPTIONS: { value: ScriptureDisplay; label: string }[] = [
  { value: "off", label: "Off" },
  { value: "tag", label: "Corner tag" },
  { value: "card", label: "Card" },
];

/** The clip is on YouTube, scheduled there, or on its way: a new look reaches new downloads and future posts only. */
export const postedOrScheduled = (c: ClipSummary) => c.youtube != null || c.youtubeUploading || c.youtubeJob?.status === "queued" || c.youtubeJob?.status === "running";

function Picker({ clip, sermon, preview, onSaved }: { clip: ClipSummary; sermon: SermonDetail; preview: CaptionPreview; onSaved: () => void }) {
  const churchStyle = preview.branding.captionStyle ?? "CaptionsOnly";
  const clipStyle = clip.look.style ?? churchStyle;
  const [style, setStyle] = useState<CaptionStyleId>(clipStyle);
  const [showTitle, setShowTitle] = useState<boolean | null>(clip.look.style ? clip.look.showTitle : preview.branding.captionShowTitle);
  const [placement, setPlacement] = useState<CaptionPlacement>(clip.look.placement ?? preview.branding.captionPlacement ?? DEFAULT_CAPTION_PLACEMENT);
  const [display, setDisplay] = useState<ScriptureDisplay>(clip.look.scripture.display);
  const [reference, setReference] = useState(clip.look.scripture.reference ?? "");
  const [verse, setVerse] = useState(clip.look.scripture.text ?? "");
  const [speaker, setSpeaker] = useState(preview.sermonSpeaker ?? "");
  const refresh = useRefresh(sermon.id);
  const queryClient = useQueryClient();

  const look: PreviewLook = useMemo(
    // The logo's position and size are Branding's: the clip's own, which Save keeps.
    () => ({ style, showTitle, placement, logo: clip.look.logo, highlight: clip.look.highlight, scripture: { display, reference: reference || null, text: verse || null }, sermonSpeaker: speaker.trim() || null }),
    [style, showTitle, placement, clip.look.logo, clip.look.highlight, display, reference, verse, speaker],
  );
  const titleOn = showTitle ?? CAPTION_STYLES[style].titleByDefault;
  const needsReference = display !== "off" && !reference.trim();
  const clipOnly = isClipOnlyStyle(style);

  const save = useMutation({
    // The speaker goes in the same request, so a stale-tab 409 on the look leaves it unchanged too.
    mutationFn: (scope: "clip" | "church") =>
      saveClipLook(clip.id, {
        captionRevision: clip.captionRevision,
        scope,
        style,
        showTitle,
        placement,
        scripture: { display, reference: reference.trim() || null, text: verse.trim() || null },
        ...((speaker.trim() || null) !== (preview.sermonSpeaker ?? null) ? { sermonSpeaker: speaker.trim() || null } : {}),
      }),
    onSuccess: () => onSaved(),
    onSettled: async () => {
      // The speaker is the sermon's: every clip's preview of this sermon picks it up.
      await Promise.all([refresh(), queryClient.invalidateQueries({ queryKey: ["studio", "caption-preview"] })]);
    },
  });

  const pick = (id: CaptionStyleId) => {
    setStyle(id);
    // A new style starts from its own top-title default.
    if (id !== style) setShowTitle(null);
  };

  return (
    <div className="grid gap-6 lg:grid-cols-[auto_minmax(0,1fr)]" data-testid="style-picker">
      {/* The chosen style, large, with sound and controls (desktop). On a phone the strip below is the preview. */}
      <div className="relative mx-auto hidden aspect-[9/16] h-[min(68vh,640px)] overflow-hidden rounded-2xl bg-black shadow-2xl ring-1 ring-line lg:block">
        <LazyStylePlayer preview={preview} look={look} playing controls label={`${CAPTION_STYLES[style].label} on this clip`} />
      </div>

      <div className="min-w-0 space-y-5">
        <div>
          <h2 className="text-2xl font-semibold tracking-tight text-balance">Caption style</h2>
          <p className="mt-1.5 text-sm text-muted text-pretty">Tap a style to see it on this clip, with your church's branding. Nothing changes until you save.</p>
        </div>

        {postedOrScheduled(clip) && (
          <p className="note-warn" data-testid="style-posted-note">
            This clip is already {clip.youtube?.publishAt && new Date(clip.youtube.publishAt) > new Date() ? "scheduled" : "posted"} on YouTube. A new style applies to new downloads and
            future posts, not to what's already posted.
          </p>
        )}

        <StyleStrip preview={preview} look={look} selected={style} clipStyle={clipStyle} churchStyle={churchStyle} onPick={pick} />

        <fieldset className="panel space-y-4 p-4" aria-label="Extras">
          <label className="flex items-center justify-between gap-4">
            <span className="min-w-0">
              <span className="block text-sm font-medium">{style === "KaraokeBanner" ? "Title banner" : "Top title"}</span>
              <span className="block text-xs text-faint text-pretty">{titleOn ? (preview.shortTitle ? "Shown. A long title uses a shorter version on screen." : "Shown at the top, up to 2 lines.") : "Not shown."}</span>
            </span>
            <Switch checked={titleOn} onChange={(on) => setShowTitle(on)} testId="style-title-toggle" />
          </label>

          <div className="border-t border-line pt-4">
            <span className="block text-sm font-medium">Position</span>
            <span className="block text-xs text-faint text-pretty">{placementNote(placement)}</span>
            <div className="mt-2">
              <Segmented label="Position" value={placement} options={PLACEMENT_OPTIONS} onChange={setPlacement} testId="placement" />
            </div>
          </div>

          <div className="border-t border-line pt-4">
            <span className="block text-sm font-medium">Scripture</span>
            <div className="mt-2">
              <Segmented label="Scripture" value={display} options={SCRIPTURE_OPTIONS} onChange={setDisplay} testId="scripture" />
            </div>
            {display !== "off" && (
              <div className="mt-3 grid gap-3 sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)]">
                <label className="block min-w-0">
                  <span className="field-label">Reference</span>
                  <input
                    className="field-input w-full"
                    value={reference}
                    maxLength={BRANDING_RULES.scriptureReferenceMaxLength}
                    placeholder="Micah 6:8"
                    onChange={(e) => setReference(e.target.value)}
                    aria-invalid={needsReference || undefined}
                    data-testid="scripture-reference"
                  />
                </label>
                {display === "card" && (
                  <label className="block min-w-0">
                    <span className="field-label">Verse on the card (optional)</span>
                    <input className="field-input w-full" value={verse} maxLength={BRANDING_RULES.scriptureTextMaxLength} placeholder="Do justice, love mercy…" onChange={(e) => setVerse(e.target.value)} data-testid="scripture-text" />
                  </label>
                )}
              </div>
            )}
            {display === "off" && clip.look.scripture.reference && <p className="mt-2 text-xs text-faint">Suggested from what's said: {clip.look.scripture.reference}</p>}
          </div>

          {style === "OnAir" && (
            <label className="block border-t border-line pt-4">
              <span className="block text-sm font-medium">Speaker name for this sermon</span>
              <span className="block text-xs text-faint text-pretty">
                {preview.churchSpeaker ? `Leave empty to use “${preview.churchSpeaker}” from Branding.` : "Leave empty to hide the name line, or set one for every sermon in Branding."} Only the clips' name
                line changes; the preacher in the podcast and YouTube text stays as it is.
              </span>
              <input className="field-input mt-2 w-full" value={speaker} maxLength={BRANDING_RULES.speakerMaxLength} placeholder={preview.churchSpeaker ?? "No name shown"} onChange={(e) => setSpeaker(e.target.value)} data-testid="speaker-sermon" />
            </label>
          )}
        </fieldset>

        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn-primary grow sm:grow-0" disabled={save.isPending || needsReference} onClick={() => save.mutate("clip")} data-testid="style-save-clip">
            {save.isPending && save.variables === "clip" ? "Saving…" : "Use for this clip only"}
          </button>
          <button type="button" className="btn-secondary grow sm:grow-0" disabled={save.isPending || needsReference || clipOnly} onClick={() => save.mutate("church")} aria-describedby="style-save-note" data-testid="style-save-church">
            {save.isPending && save.variables === "church" ? "Saving…" : "Set as church default"}
          </button>
        </div>
        <p id="style-save-note" className="text-xs text-faint text-pretty">
          {needsReference
            ? "Add the scripture reference, or set Scripture to Off."
            : clipOnly
              ? `${CAPTION_STYLES[style].label} takes about twice as long to make, so it can't be the church default. You can still use it for this clip.`
              : "Either way this clip renders again with the new look. The church default is what every new clip starts with; clips already made keep theirs."}
        </p>
        <ErrorNote error={save.error} />
      </div>
    </div>
  );
}

/**
 * All 7 styles as playing tiles: a grid on wide screens, a swipeable strip on a phone. A tile plays while it is on
 * screen and holds a still frame otherwise.
 */
function StyleStrip({
  preview,
  look,
  selected,
  clipStyle,
  churchStyle,
  onPick,
}: {
  preview: CaptionPreview;
  look: PreviewLook;
  selected: CaptionStyleId;
  clipStyle: CaptionStyleId;
  churchStyle: CaptionStyleId;
  onPick: (id: CaptionStyleId) => void;
}) {
  return (
    <ul
      className="-mx-4 flex snap-x snap-mandatory scroll-px-4 gap-3 overflow-x-auto px-4 pb-2 sm:mx-0 sm:grid sm:snap-none sm:grid-cols-[repeat(auto-fill,minmax(5.75rem,1fr))] sm:overflow-visible sm:px-0"
      aria-label="Caption styles"
      data-testid="style-tiles"
    >
      {CAPTION_STYLE_IDS.map((id) => (
        <StyleTile key={id} id={id} preview={preview} look={{ ...look, style: id }} selected={id === selected} isClip={id === clipStyle} isChurch={id === churchStyle} onPick={() => onPick(id)} />
      ))}
    </ul>
  );
}

function StyleTile({
  id,
  preview,
  look,
  selected,
  isClip,
  isChurch,
  onPick,
}: {
  id: CaptionStyleId;
  preview: CaptionPreview;
  look: PreviewLook;
  selected: boolean;
  isClip: boolean;
  isChurch: boolean;
  onPick: () => void;
}) {
  const ref = useRef<HTMLLIElement>(null);
  const visible = useVisible(ref);
  return (
    <li ref={ref} className="w-[38vw] max-w-44 shrink-0 snap-start sm:w-auto sm:max-w-none" data-testid="style-tile" data-style={id}>
      <button type="button" onClick={onPick} aria-pressed={selected} className="group block w-full text-left">
        <span
          className={`relative block aspect-[9/16] overflow-hidden rounded-xl bg-black transition-shadow duration-150 ${selected ? "ring-2 ring-brand" : "ring-1 ring-line group-hover:ring-line-strong"}`}
        >
          <LazyStylePlayer preview={preview} look={look} playing={visible} label={`${CAPTION_STYLES[id].label} on this clip`} />
        </span>
        <span className="mt-2 block text-sm leading-snug font-medium text-pretty">{CAPTION_STYLES[id].label}</span>
        {isClipOnlyStyle(id) && (
          <span className="mt-0.5 block text-xs leading-snug text-faint text-pretty" data-testid="style-slow-note">
            Takes about twice as long to make
          </span>
        )}
        <span className="mt-1 flex flex-wrap gap-1">
          {isChurch && <Badge testId="badge-church">Church default</Badge>}
          {isClip && <Badge testId="badge-clip">This clip</Badge>}
        </span>
      </button>
    </li>
  );
}

const Badge = ({ children, testId }: { children: React.ReactNode; testId: string }) => (
  <span className="inline-flex rounded-full bg-white/[0.07] px-2 py-0.5 text-[11px] font-medium text-muted ring-1 ring-line ring-inset" data-testid={testId}>
    {children}
  </span>
);

/** Whether most of the element is on screen. */
function useVisible(ref: React.RefObject<HTMLElement | null>): boolean {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setVisible(Boolean(e?.isIntersecting)), { threshold: 0.6 });
    io.observe(el);
    return () => io.disconnect();
  }, [ref]);
  return visible;
}

export function Switch({ checked, onChange, testId, label }: { checked: boolean; onChange: (on: boolean) => void; testId?: string; label?: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`relative h-6 w-11 shrink-0 rounded-full transition-colors duration-150 ${checked ? "bg-brand" : "bg-white/15"}`}
      data-testid={testId}
    >
      <span className={`absolute top-0.5 left-0.5 size-5 rounded-full bg-white shadow transition-transform duration-150 ${checked ? "translate-x-5" : ""}`} />
    </button>
  );
}
