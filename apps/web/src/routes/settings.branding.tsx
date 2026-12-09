import { CAPTION_STYLES, fixSpokenText, resolveColors } from "@studio/captions";
import { highlightHex as hexFor } from "@studio/shared";
import { BRAND_FONT_IDS, BRANDING_RULES, CAPTION_STYLE_IDS, DEFAULT_CAPTION_PLACEMENT, DEFAULT_LOGO_POSITION, DEFAULT_LOGO_SIZE, HIGHLIGHT_MAIN, type BrandFontId, type CaptionPlacement, type CaptionPreview, type ChurchBranding, type LogoPosition, type LogoSize, type SaveBrandingInput } from "@studio/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useRef, useState } from "react";
import type { PreviewLook } from "../components/caption-player";
import { ErrorNote } from "../components/publishing";
import { LOGO_SIZE_OPTIONS, LogoPositionPicker, logoPositionNote, PLACEMENT_OPTIONS, placementNote, Segmented } from "../components/segmented";
import { Switch } from "../components/style-picker";
import { LazyStylePlayer } from "../components/style-player";
import { Icon } from "../components/ui";
import { brandingQuery, captionPreviewQuery, churchesQuery, saveBranding, uploadLogo } from "../lib/api";

export const Route = createFileRoute("/settings/branding")({
  // One church per Studio for now (no sign-in yet): the first church.
  loader: async ({ context }) => {
    const { churches } = await context.queryClient.ensureQueryData(churchesQuery);
    const church = churches[0] ?? null;
    return { branding: church ? await context.queryClient.ensureQueryData(brandingQuery(church.id)) : null };
  },
  head: () => ({ meta: [{ title: "Branding · Everyfield Studio" }] }),
  component: BrandingPage,
});

function BrandingPage() {
  const loaded = Route.useLoaderData();
  const { data } = useQuery({ ...brandingQuery(loaded.branding?.churchId ?? ""), initialData: loaded.branding ?? undefined, enabled: Boolean(loaded.branding) });
  return (
    <div className="mx-auto max-w-[160rem] px-4 pt-6 pb-28 sm:px-8 sm:pt-8">
      <header>
        <p className="text-xs font-medium tracking-[0.14em] text-faint uppercase">Settings</p>
        <h1 className="mt-1.5 text-3xl font-semibold tracking-tight">Branding</h1>
        <p className="mt-2 max-w-xl text-sm text-muted text-pretty">Your logo, colors and font on every clip's captions, where captions sit, and the speaker name on the On air style.</p>
      </header>
      {!data ? (
        <p className="note-muted mt-8">There's no church in Studio.</p>
      ) : (
        <BrandingForm key={data.churchId} saved={data} />
      )}
    </div>
  );
}

const COLOR_ROLES = ["Main color: banners, boxes, the spoken word", "Second color: small accents (optional)", "Third color: saved for intro and outro cards later"] as const;
const DEFAULT_NEW_COLORS = ["#2563eb", "#f59e0b", "#10b981"];

function BrandingForm({ saved }: { saved: ChurchBranding }) {
  const queryClient = useQueryClient();
  const [colors, setColors] = useState<string[]>(saved.colors);
  const [font, setFont] = useState<BrandFontId | null>(saved.font);
  const [logoOn, setLogoOn] = useState(saved.logoOn);
  const [speaker, setSpeaker] = useState(saved.speakerName ?? "");
  const savedPlacement = saved.captionPlacement ?? DEFAULT_CAPTION_PLACEMENT;
  const [placement, setPlacement] = useState<CaptionPlacement>(savedPlacement);
  const savedLogoPosition = saved.logoPosition ?? DEFAULT_LOGO_POSITION;
  const savedLogoSize = saved.logoSize ?? DEFAULT_LOGO_SIZE;
  const [logoPosition, setLogoPosition] = useState<LogoPosition>(savedLogoPosition);
  const [logoSize, setLogoSize] = useState<LogoSize>(savedLogoSize);
  const savedHighlight = saved.highlightColor ?? HIGHLIGHT_MAIN;
  const [highlight, setHighlight] = useState<string>(savedHighlight);
  // The logo as it will be after Save: the saved one, none, or an upload staged on the server until Save.
  const [logo, setLogo] = useState<{ url: string | null; change: SaveBrandingInput["logo"] }>({ url: saved.logoUrl, change: "keep" });
  const file = useRef<HTMLInputElement>(null);

  const refresh = async (b: ChurchBranding) => {
    queryClient.setQueryData(brandingQuery(b.churchId).queryKey, b);
    await queryClient.invalidateQueries({ queryKey: ["studio", "caption-preview"] });
  };
  const upload = useMutation({
    mutationFn: (f: File) => uploadLogo(saved.churchId, f, typeof logo.change === "object" ? logo.change.upload : undefined),
    onSuccess: (u) => {
      setLogo({ url: u.logoUrl, change: { upload: u.upload } });
      setLogoOn(true);
    },
  });
  const removeLogo = () => {
    setLogo({ url: null, change: saved.logoUrl ? "remove" : "keep" });
    setLogoOn(false);
  };
  const save = useMutation({
    mutationFn: () => saveBranding(saved.churchId, { colors, font, logo: logo.change, logoOn, captionPlacement: placement, logoPosition, logoSize, highlightColor: highlight, speakerName: speaker.trim() || null }),
    onSuccess: async (b) => {
      setLogo({ url: b.logoUrl, change: "keep" });
      setLogoOn(b.logoOn);
      await refresh(b);
    },
  });

  const validColors = colors.filter((c) => /^#[0-9a-f]{6}$/i.test(c));
  const dirty = logo.change !== "keep" || JSON.stringify([validColors, font, logoOn, placement, logoPosition, logoSize, highlight, speaker.trim() || null]) !==
      JSON.stringify([saved.colors, saved.font, saved.logoOn, savedPlacement, savedLogoPosition, savedLogoSize, savedHighlight, saved.speakerName]);
  const highlightHex = hexFor(highlight, validColors);
  const notes = useMemo(
    () => [...new Set(CAPTION_STYLE_IDS.flatMap((id) => resolveColors(id, { colors: validColors, highlight: highlightHex }).notes))],
    [validColors.join(), highlightHex],
  );
  const brand = useMemo(() => ({ colors: validColors, font, logo: logo.url, logoOn: logoOn && Boolean(logo.url) }), [validColors.join(), font, logo.url, logoOn]);

  return (
    <div className="mt-8 grid gap-8 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
      <div className="space-y-6">
        <section aria-labelledby="brand-logo" className="panel p-4">
          <h2 id="brand-logo" className="text-sm font-semibold">
            Logo
          </h2>
          <p className="mt-1 text-xs text-faint text-pretty">A PNG with a transparent background. A white version reads best on video.</p>
          <div className="mt-3 flex items-center gap-3">
            <div className="grid h-16 w-28 shrink-0 place-items-center overflow-hidden rounded-lg bg-[repeating-conic-gradient(#2a2a2e_0%_25%,#1d1d1f_0%_50%)] bg-[length:12px_12px] ring-1 ring-line">
              {logo.url ? <img src={logo.url} alt="Your logo" className="max-h-full max-w-full object-contain p-1.5" data-testid="brand-logo-img" /> : <span className="text-xs text-faint">No logo</span>}
            </div>
            <div className="flex min-w-0 flex-wrap gap-2">
              <button type="button" className="btn-secondary px-3 py-1.5 text-sm" onClick={() => file.current?.click()} disabled={upload.isPending}>
                <Icon name="upload" className="size-3.5" />
                {upload.isPending ? "Uploading…" : logo.url ? "Replace" : "Upload PNG"}
              </button>
              {logo.url && (
                <button type="button" className="btn-ghost px-3 py-1.5 text-sm" onClick={removeLogo}>
                  Remove
                </button>
              )}
            </div>
            <input
              ref={file}
              type="file"
              accept="image/png"
              className="sr-only"
              data-testid="brand-logo-input"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) upload.mutate(f);
                e.target.value = "";
              }}
            />
          </div>
          {logo.url && (
            <label className="mt-3 flex items-center justify-between gap-3 border-t border-line pt-3 text-sm">
              Show the logo on clips
              <Switch checked={logoOn} onChange={setLogoOn} testId="brand-logo-on" />
            </label>
          )}
          {logo.url && logoOn && (
            <div className="mt-3 space-y-3 border-t border-line pt-3" data-testid="brand-logo-layout">
              <div>
                <p className="text-sm">Position</p>
                <p className="mt-0.5 text-xs text-faint text-pretty">{logoPositionNote(logoPosition)}</p>
                <div className="mt-2">
                  <LogoPositionPicker value={logoPosition} onChange={setLogoPosition} testId="brand-logo-position" />
                </div>
              </div>
              <div>
                <p className="text-sm">Size</p>
                <div className="mt-2">
                  <Segmented label="Logo size" value={logoSize} options={LOGO_SIZE_OPTIONS} onChange={setLogoSize} testId="brand-logo-size" />
                </div>
              </div>
              <p className="text-xs text-faint text-pretty">New clips start with these; clips already made keep theirs.</p>
            </div>
          )}
          {logo.change !== "keep" && (
            <p className="mt-2 text-xs text-faint text-pretty" data-testid="brand-logo-unsaved">
              {logo.url ? "New logo: clips use it after you save." : "Clips keep the logo until you save."}
            </p>
          )}
          <ErrorNote error={upload.error} />
        </section>

        <section aria-labelledby="brand-colors" className="panel p-4">
          <h2 id="brand-colors" className="text-sm font-semibold">
            Colors
          </h2>
          <ul className="mt-3 space-y-3">
            {colors.map((c, i) => (
              <li key={i} className="flex items-center gap-2">
                <input type="color" value={/^#[0-9a-f]{6}$/i.test(c) ? c : "#000000"} onChange={(e) => setColors(colors.with(i, e.target.value))} aria-label={`Color ${i + 1}`} className="size-9 shrink-0 cursor-pointer rounded-lg border-0 bg-transparent p-0" />
                <label className="min-w-0 flex-1">
                  <span className="block text-xs text-faint text-pretty">
                    {COLOR_ROLES[i]}
                  </span>
                  <input className="field-input mt-1 w-full font-mono text-sm" value={c} maxLength={7} onChange={(e) => setColors(colors.with(i, e.target.value.trim()))} aria-invalid={!/^#[0-9a-f]{6}$/i.test(c) || undefined} data-testid={`brand-color-${i}`} />
                </label>
                <button type="button" className="btn-ghost size-9 shrink-0 p-0" aria-label={`Remove color ${i + 1}`} onClick={() => setColors(colors.filter((_, k) => k !== i))}>
                  <Icon name="x" className="size-3.5" />
                </button>
              </li>
            ))}
          </ul>
          {colors.length < BRANDING_RULES.maxColors && (
            <button type="button" className="btn-ghost -ml-2 mt-2 px-2 py-1 text-sm" onClick={() => setColors([...colors, DEFAULT_NEW_COLORS[colors.length]!])} data-testid="brand-color-add">
              + Add a color
            </button>
          )}
          {colors.length === 0 && <p className="mt-1 text-xs text-faint">No colors: each style keeps its own.</p>}
          {notes.length > 0 && (
            <ul className="note-muted mt-3 space-y-1" data-testid="brand-contrast-notes">
              {notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          )}
        </section>

        <HighlightSection value={highlight} onChange={setHighlight} colors={validColors} />

        <section aria-labelledby="brand-font" className="panel p-4">
          <label>
            <span id="brand-font" className="text-sm font-semibold">
              Font
            </span>
            <select className="field-input mt-2 w-full" value={font ?? ""} onChange={(e) => setFont((e.target.value || null) as BrandFontId | null)} data-testid="brand-font">
              <option value="">Each style's own font</option>
              {BRAND_FONT_IDS.map((f) => (
                <option key={f} value={f}>
                  {f}
                </option>
              ))}
            </select>
          </label>
        </section>

        <section aria-labelledby="brand-placement" className="panel p-4">
          <h2 id="brand-placement" className="text-sm font-semibold">
            Caption position
          </h2>
          <p className="mt-1 text-xs text-faint text-pretty">{placementNote(placement)} New clips start with it; clips already made keep theirs (change one in Caption style).</p>
          <div className="mt-3">
            <Segmented label="Caption position" value={placement} options={PLACEMENT_OPTIONS} onChange={setPlacement} testId="brand-placement" />
          </div>
        </section>

        <section aria-labelledby="brand-speaker" className="panel p-4">
          <label>
            <span id="brand-speaker" className="text-sm font-semibold">
              Speaker name
            </span>
            <span className="mt-1 block text-xs text-faint text-pretty">On the On air style's lower third. A sermon's own speaker replaces it; with neither, the name line is hidden.</span>
            <input className="field-input mt-2 w-full" value={speaker} maxLength={BRANDING_RULES.speakerMaxLength} placeholder="Pastor Ana Ruiz" onChange={(e) => setSpeaker(e.target.value)} data-testid="brand-speaker" />
          </label>
        </section>
      </div>

      {/* Sticky beside the settings on a wide screen, so the preview stays in view while they scroll. */}
      <section aria-labelledby="brand-preview" className="min-w-0 lg:sticky lg:top-6 lg:self-start">
        <h2 id="brand-preview" className="mb-1 text-sm font-semibold">
          Preview on your clip
        </h2>
        <p className="mb-3 text-xs text-faint text-pretty">Every style with these settings, before you save.</p>
        {saved.previewClipId ? <BrandPreview clipId={saved.previewClipId} brand={brand} placement={placement} logo={{ position: logoPosition, size: logoSize }} highlight={highlight} churchSpeaker={speaker.trim() || null} churchStyle={saved.captionStyle ?? "CaptionsOnly"} /> : <p className="note-muted">Make clips from a sermon to preview your branding on your own footage.</p>}
      </section>

      <div className="fixed inset-x-0 bottom-0 z-20 border-t border-line bg-canvas/90 px-4 py-3 backdrop-blur md:left-56 sm:px-8">
        <div className="mx-auto flex max-w-[160rem] flex-wrap items-center justify-between gap-3">
          <p className="min-w-0 flex-1 basis-48 text-xs text-faint text-pretty">{save.isSuccess && !dirty ? "Saved. New clips, and clips that render again, use it." : "New clips, and clips that render again, use these settings."}</p>
          <button type="button" className="btn-primary" disabled={!dirty || save.isPending || validColors.length !== colors.length} onClick={() => save.mutate()} data-testid="brand-save">
            {save.isPending ? "Saving…" : "Save"}
          </button>
        </div>
        <div className="mx-auto max-w-[160rem]">
          <ErrorNote error={save.error} />
        </div>
      </div>
    </div>
  );
}

function BrandPreview({ clipId, brand, placement, logo, highlight, churchSpeaker, churchStyle }: { clipId: string; brand: PreviewLook["brand"]; placement: CaptionPlacement; logo: PreviewLook["logo"]; highlight: string; churchSpeaker: string | null; churchStyle: string }) {
  const preview = useQuery(captionPreviewQuery(clipId, 0));
  if (preview.error) return <ErrorNote error={preview.error} />;
  if (!preview.data) return <div className="shimmer aspect-[9/16] w-40 rounded-xl bg-surface" />;
  const p: CaptionPreview = preview.data;
  return (
    // Tiles grow with the window: each is as wide as lets two rows of 9:16 tiles, their labels, the page header above
    // and the Save bar below (about 25rem in all) fit its height, so both rows show on load and the sticky panel stays
    // in view; never under 9rem (two columns on a phone); as many columns as fit the width.
    <ul className="grid gap-3 [--tile:max(9rem,calc((100dvh-25rem)*9/32))] [grid-template-columns:repeat(auto-fill,minmax(min(100%,var(--tile)),var(--tile)))]" data-testid="brand-preview">
      {CAPTION_STYLE_IDS.map((id) => (
        <li key={id} className="min-w-0">
          <span className="relative block aspect-[9/16] overflow-hidden rounded-xl bg-black ring-1 ring-line">
            <LazyStylePlayer preview={p} look={{ style: id, showTitle: null, placement, logo, highlight, scripture: { display: "off", reference: null, text: null }, brand, churchSpeaker }} playing label={`${CAPTION_STYLES[id].label} with your branding`} />
          </span>
          <span className="mt-1.5 block text-sm font-medium text-pretty">{CAPTION_STYLES[id].label}</span>
          {id === churchStyle && <span className="text-xs text-faint">Church default</span>}
        </li>
      ))}
    </ul>
  );
}

const HEX6 = /^#[0-9a-f]{6}$/i;
const ROLES = [
  { role: "main", label: "Main color" },
  { role: "second", label: "Second color" },
  { role: "third", label: "Third color" },
] as const;

/**
 * The spoken word's highlight: a brand colour by role (Main by default; kept as the role, so editing that colour
 * moves the highlight with it) or a custom one. Shows what clips actually draw, from the same `resolveColors` the
 * render uses: the spoken word's text (Captions only, On air, Bold, Glow) and the Karaoke box, with a plain line when
 * a colour had to be adjusted to read.
 */
function HighlightSection({ value, onChange, colors }: { value: string; onChange: (v: string) => void; colors: string[] }) {
  const isRole = (ROLES as readonly { role: string }[]).some((r) => r.role === value);
  const [mode, setMode] = useState<"role" | "custom">(isRole ? "role" : "custom");
  const [custom, setCustom] = useState(!isRole && HEX6.test(value) ? value : "#4fc3f7");
  const hex = hexFor(value, colors);
  // A role whose colour was removed draws the main colour: show Main as picked.
  const shown = value !== "main" && (ROLES as readonly { role: string }[]).some((r) => r.role === value) && !hex ? "main" : value;
  const brand = { colors, ...(hex ? { highlight: hex } : {}) };
  const text = resolveColors("CaptionsOnly", brand).spokenText;
  const box = resolveColors("KaraokeBanner", brand).spokenBox.background;
  // What the pick was before any adjustment (the main colour by default), and how it was adjusted for text.
  const picked = hex ?? colors[0];
  const fix = picked ? fixSpokenText(picked, text) : null;
  const chip = (key: string, label: string, swatch: string | undefined, on: boolean, pick: () => void) => (
    <button
      key={key}
      type="button"
      role="radio"
      aria-checked={on}
      onClick={pick}
      className={`flex items-center gap-2 rounded-full py-1 pr-3 pl-1 text-sm ring-1 transition-colors duration-150 ring-inset ${on ? "bg-cream text-black ring-cream" : "text-muted ring-line hover:text-ink"}`}
      data-testid={`brand-highlight-${key}`}
    >
      <span aria-hidden className="size-6 rounded-full ring-1 ring-black/20" style={{ background: swatch ?? text }} />
      {label}
    </button>
  );
  const swatch = (c: string, what: string, testId: string) => (
    <span className="flex items-center gap-2" data-testid={testId}>
      <span aria-hidden className="size-4 shrink-0 rounded ring-1 ring-black/20" style={{ background: c }} />
      <span>
        <span className="font-mono">{c}</span> {what}
      </span>
    </span>
  );
  return (
    <section aria-labelledby="brand-highlight" className="panel p-4">
      <h2 id="brand-highlight" className="text-sm font-semibold">
        Highlight color
      </h2>
      <p className="mt-1 text-xs text-faint text-pretty">The spoken word, as it's said. New clips start with it; clips already made keep theirs.</p>
      <div role="radiogroup" aria-label="Highlight color" className="mt-3 flex flex-wrap gap-2">
        {ROLES.filter((r, i) => i === 0 || colors[i]).map((r, i) =>
          chip(r.role, i === 0 && !colors[0] ? "Style's color" : r.label, colors[i], mode === "role" && shown === r.role, () => {
            setMode("role");
            onChange(r.role);
          }),
        )}
        {chip("custom", "Custom", custom, mode === "custom", () => {
          setMode("custom");
          onChange(custom);
        })}
      </div>
      {mode === "custom" && (
        <label className="mt-3 flex items-center gap-2 text-sm">
          <input
            type="color"
            value={custom}
            onChange={(e) => {
              setCustom(e.target.value);
              onChange(e.target.value);
            }}
            aria-label="Custom highlight color"
            className="size-9 shrink-0 cursor-pointer rounded-lg border-0 bg-transparent p-0"
            data-testid="brand-highlight-custom-input"
          />
          <span className="font-mono text-xs text-faint">{custom}</span>
        </label>
      )}
      <div className="mt-3 space-y-1.5 text-xs text-faint" data-testid="brand-highlight-used">
        <p>On your clips:</p>
        {swatch(text, "spoken word (Captions only, On air, Bold, Glow)", "brand-highlight-used-text")}
        {swatch(box, "box behind the spoken word (Karaoke + banner)", "brand-highlight-used-box")}
        {fix?.changed && (
          <p className="text-pretty">
            {fix.reason === "grey"
              ? "Your pick is too close to white, grey or black to stand out, so the style's own color is used."
              : fix.reason === "tooDark"
                ? `Lightened from ${picked}, same hue, so it reads against the dark outline${box !== picked ? " and as a box" : ""}.`
                : `Deepened from ${picked}, same hue, so it stands out from the white words.`}
          </p>
        )}
      </div>
    </section>
  );
}
