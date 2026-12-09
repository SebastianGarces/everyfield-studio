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
