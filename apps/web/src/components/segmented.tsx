import type { LogoPosition } from "@studio/shared";

/**
 * A small set of mutually exclusive choices as a pill row (a radio group). Wraps on a narrow screen. Each option's
 * test id is `${testId}-${value}`.
 */
export function Segmented<T extends string>({ label, value, options, onChange, testId }: { label: string; value: T; options: readonly { value: T; label: string }[]; onChange: (v: T) => void; testId: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex flex-wrap gap-1 rounded-full bg-white/[0.05] p-1 ring-1 ring-line ring-inset">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={`rounded-full px-3.5 py-1.5 text-sm transition-colors duration-150 ${value === o.value ? "bg-cream text-black" : "text-muted hover:text-ink"}`}
          data-testid={`${testId}-${o.value}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Where captions and the top title sit across the frame: the picker's and Branding's Position setting. */
export const PLACEMENT_OPTIONS = [
  { value: "center", label: "Centered" },
  { value: "clearButtons", label: "Leave room for app buttons" },
] as const;

export const placementNote = (p: (typeof PLACEMENT_OPTIONS)[number]["value"]) =>
  p === "center" ? "Captions and title sit in the middle of the frame." : "Captions and title sit a little left, clear of the like and share buttons on Reels, TikTok and Shorts.";

/** The logo's size: Branding's Logo card. */
export const LOGO_SIZE_OPTIONS = [
  { value: "small", label: "Small" },
  { value: "medium", label: "Medium" },
  { value: "large", label: "Large" },
] as const;

const LOGO_POSITION_LABELS: Record<LogoPosition, string> = {
  topLeft: "Top left",
  topCenter: "Top center",
  topRight: "Top right",
  bottomLeft: "Bottom left",
  bottomRight: "Bottom right",
};

/** Where a logo at this position goes relative to the title and captions, in a sentence. */
export const logoPositionNote = (p: LogoPosition) =>
  p.startsWith("top") ? "The title moves down under the logo, so they never share a row." : "It sits just above the captions, clear of the app buttons.";

/**
 * The logo's position as a radio group laid out like the frame: three spots along the top, two along the bottom.
 * Each option's test id is `${testId}-${value}`.
 */
export function LogoPositionPicker({ value, onChange, testId }: { value: LogoPosition; onChange: (v: LogoPosition) => void; testId: string }) {
  const spot = (p: LogoPosition, col: string) => (
    <button
      key={p}
      type="button"
      role="radio"
      aria-checked={value === p}
      onClick={() => onChange(p)}
      className={`${col} rounded-lg px-2 py-1.5 text-xs whitespace-nowrap ring-1 transition-colors duration-150 ring-inset ${value === p ? "bg-cream text-black ring-cream" : "text-muted ring-line hover:text-ink"}`}
      data-testid={`${testId}-${p}`}
    >
      {LOGO_POSITION_LABELS[p]}
    </button>
  );
  return (
    <div role="radiogroup" aria-label="Logo position" className="grid grid-cols-3 gap-1.5 rounded-xl bg-white/[0.05] p-1.5 ring-1 ring-line ring-inset">
      {spot("topLeft", "col-start-1")}
      {spot("topCenter", "col-start-2")}
      {spot("topRight", "col-start-3")}
      <span aria-hidden className="col-span-3 h-6" />
      {spot("bottomLeft", "col-start-1")}
      {spot("bottomRight", "col-start-3")}
    </div>
  );
}
