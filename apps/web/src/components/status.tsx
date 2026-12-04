import type { HealthResponse, SermonStatus } from "@studio/shared";

const SERMON_STATUS: Record<SermonStatus, { label: string; className: string }> = {
  uploaded: { label: "Uploaded", className: "bg-white/[0.07] text-muted ring-line" },
  processing: { label: "Editing", className: "shimmer bg-brand/15 text-[oklch(0.88_0.08_350)] ring-brand/30" },
  ready: { label: "Ready", className: "bg-ok/10 text-[oklch(0.88_0.09_160)] ring-ok/25" },
  failed: { label: "Failed", className: "bg-danger/10 text-[oklch(0.86_0.08_25)] ring-danger/25" },
};

export function SermonStatusBadge({ status }: { status: SermonStatus }) {
  const s = SERMON_STATUS[status];
  return <span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset ${s.className}`}>{s.label}</span>;
}

/** API + database connection indicator. */
export function SystemStatus({ health, error }: { health: HealthResponse | null; error: string | null }) {
  const state = !health ? "down" : health.db.ok ? "ok" : "degraded";
  const label = { ok: "Connected", degraded: "Database unreachable", down: "API unreachable" }[state];
  const dot = { ok: "bg-ok", degraded: "bg-warn", down: "bg-danger" }[state];
  const detail = state === "ok" ? `API and database connected · db ${health?.db.latencyMs} ms` : (health?.db.error ?? error ?? "");
  return (
    <div data-testid="system-status" data-state={state} className="flex items-center gap-2 text-xs text-muted" title={detail}>
      <span aria-hidden className={`size-1.5 rounded-full ${dot}`} />
      <span>{label}</span>
      {state === "ok" && <span className="text-faint tabular-nums">{health?.db.latencyMs} ms</span>}
    </div>
  );
}
