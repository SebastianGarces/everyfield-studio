import type { HealthResponse, SermonStatus } from "@studio/shared";

const SERMON_STATUS: Record<SermonStatus, { label: string; className: string }> = {
  uploaded: { label: "Uploaded", className: "bg-slate-100 text-slate-700" },
  processing: { label: "Processing", className: "bg-amber-50 text-amber-800" },
  ready: { label: "Ready", className: "bg-emerald-50 text-emerald-800" },
  failed: { label: "Failed", className: "bg-red-50 text-red-700" },
};

export function SermonStatusBadge({ status }: { status: SermonStatus }) {
  const s = SERMON_STATUS[status];
  return <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${s.className}`}>{s.label}</span>;
}

/** API + database connection indicator for the header. */
export function SystemStatus({ health, error }: { health: HealthResponse | null; error: string | null }) {
  const state = !health ? "down" : health.db.ok ? "ok" : "degraded";
  const label = { ok: "API and database connected", degraded: "API up, database unreachable", down: "API unreachable" }[state];
  const dot = { ok: "bg-emerald-500", degraded: "bg-amber-500", down: "bg-red-500" }[state];
  const detail = state === "ok" ? `db ${health?.db.latencyMs} ms` : (health?.db.error ?? error ?? "");
  return (
    <div data-testid="system-status" data-state={state} className="flex items-center gap-2 rounded-full border border-line bg-white px-3 py-1 text-xs" title={detail}>
      <span aria-hidden className={`size-2 rounded-full ${dot}`} />
      <span className="font-medium">{label}</span>
      {state === "ok" && <span className="text-muted tabular-nums">{detail}</span>}
    </div>
  );
}
