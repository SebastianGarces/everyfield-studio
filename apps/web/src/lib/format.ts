export function formatDuration(seconds: number | null): string {
  if (seconds == null) return "—";
  const s = Math.round(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h}h ${String(m).padStart(2, "0")}m` : `${m}m ${String(s % 60).padStart(2, "0")}s`;
}

/** Dates are stored as YYYY-MM-DD (the day it was preached, no time zone); format without shifting the day. */
export function formatPreachedOn(date: string | null): string {
  if (!date) return "—";
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!)).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

/** A position in a recording: `m:ss` or `h:mm:ss`, with tenths when they matter (`1:15.5`). */
export function formatTimestamp(seconds: number | null): string {
  if (seconds == null || !Number.isFinite(seconds)) return "—";
  const tenths = Math.round(Math.max(0, seconds) * 10);
  const whole = Math.floor(tenths / 10);
  const frac = tenths % 10;
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = String(whole % 60).padStart(2, "0");
  const base = h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
  return frac ? `${base}.${frac}` : base;
}

/** A playback clock's parts, always to the tenth, so the readout never changes width as it ticks. */
export function clockParts(seconds: number, hours = false): { h: number; m: number; s: number; t: number } {
  const tenths = Math.round(Math.max(0, Number.isFinite(seconds) ? seconds : 0) * 10);
  const whole = Math.floor(tenths / 10);
  return { h: hours ? Math.floor(whole / 3600) : 0, m: hours ? Math.floor((whole % 3600) / 60) : Math.floor(whole / 60), s: whole % 60, t: tenths % 10 };
}

/** `m:ss.t` (or `h:mm:ss.t`): like formatTimestamp, but the tenth is always shown. */
export function formatClock(seconds: number, hours = false): string {
  const { h, m, s, t } = clockParts(seconds, hours);
  const ss = String(s).padStart(2, "0");
  return hours ? `${h}:${String(m).padStart(2, "0")}:${ss}.${t}` : `${m}:${ss}.${t}`;
}

/** Parse `ss`, `m:ss` or `h:mm:ss` (decimals allowed in the seconds). Null when it isn't a time. */
export function parseTimestamp(text: string): number | null {
  const parts = text.trim().split(":");
  if (parts.length === 0 || parts.length > 3 || parts.some((p) => !/^\d+(\.\d+)?$/.test(p))) return null;
  const nums = parts.map(Number);
  if (nums.slice(1).some((n) => n >= 60)) return null;
  return nums.reduce((acc, n) => acc * 60 + n, 0);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024 ** 2) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

/** The note a pastor sees when an opening or closing clip is missing (spec criterion 1). */
export function missingClipsNote(hasOpening: boolean, hasClosing: boolean): string | null {
  if (hasOpening && hasClosing) return null;
  if (!hasOpening && !hasClosing) return "No opening or closing clip: the sermon will have neither.";
  return hasOpening ? "No closing clip: the sermon will end without one." : "No opening clip: the sermon will start without one.";
}
