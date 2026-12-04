import type { OrderConfidence, OrderedPart, PartsOrder } from "@studio/shared";
import { useState } from "react";
import { formatDuration } from "../lib/format";

const CONFIDENCE: Record<OrderConfidence, { label: string; className: string }> = {
  high: { label: "Sure", className: "bg-ok/10 text-[oklch(0.88_0.09_160)] ring-1 ring-inset ring-ok/25" },
  medium: { label: "Likely", className: "bg-warn/10 text-[oklch(0.9_0.08_85)] ring-1 ring-inset ring-warn/25" },
  low: { label: "Check", className: "bg-danger/10 text-[oklch(0.86_0.08_25)] ring-1 ring-inset ring-danger/25" },
};

export function ConfidenceBadge({ confidence }: { confidence: OrderConfidence }) {
  const c = CONFIDENCE[confidence];
  return <span className={`inline-flex shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${c.className}`}>{c.label}</span>;
}

/** Move one item of a list to another index. */
export function moveItem<T>(list: T[], from: number, to: number): T[] {
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item!);
  return next;
}

/**
 * The detected order of a recording's files, with how sure Studio is of each and why. The pastor drags a file
 * (or uses its Up and Down buttons) to change the order before the files are joined.
 */
export function PartOrderList({
  detected,
  order,
  onChange,
  disabled,
}: {
  detected: PartsOrder;
  /** Upload ids in the order the pastor sees now. */
  order: string[];
  onChange: (order: string[]) => void;
  disabled: boolean;
}) {
  const [dragging, setDragging] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const byId = new Map(detected.parts.map((p) => [p.uploadId, p]));
  const detectedIds = detected.parts.map((p) => p.uploadId);
  const changed = order.some((id, k) => id !== detectedIds[k]);
  /** Studio's reason holds only while the file still follows the same file it did. */
  const sameNeighbour = (k: number) => {
    const at = detectedIds.indexOf(order[k]!);
    return k === 0 ? at === 0 : detectedIds[at - 1] === order[k - 1];
  };
  const parts = order.map((id) => byId.get(id)!);
  const total = parts.reduce((n, p, k) => n + p.durationSeconds - (k > 0 && sameNeighbour(k) ? p.overlapSeconds : 0), 0);

  function move(from: number, to: number) {
    if (to < 0 || to >= order.length || from === to) return;
    onChange(moveItem(order, from, to));
    setAnnouncement(`${byId.get(order[from]!)!.name} moved to position ${to + 1} of ${order.length}.`);
  }

  return (
    <section aria-labelledby="order-heading" className="space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="order-heading" className="font-medium">
          Recording order
        </h2>
        <span className="text-sm text-muted tabular-nums" data-testid="order-total">
          {order.length} files · {formatDuration(total)} in all
        </span>
      </div>
      <div className="flex items-start gap-2 rounded-xl bg-white/[0.04] px-3 py-2 text-sm ring-1 ring-line ring-inset">
        <ConfidenceBadge confidence={detected.confidence} />
        <p data-testid="order-summary">{detected.summary}</p>
      </div>
      {changed && (
        <p className="flex flex-wrap items-center gap-2 text-sm text-muted">
          You changed Studio's order.
          <button type="button" className="font-medium text-brand underline-offset-2 hover:underline" onClick={() => onChange(detectedIds)} disabled={disabled}>
            Use Studio's order
          </button>
        </p>
      )}
      <ol className="divide-y divide-line overflow-hidden rounded-2xl ring-1 ring-line ring-inset" data-testid="part-order">
        {parts.map((p, k) => (
          <PartRow
            key={p.uploadId}
            part={p}
            index={k}
            count={parts.length}
            studioReason={sameNeighbour(k)}
            disabled={disabled}
            dragging={dragging === k}
            dropTarget={over === k && dragging !== null && dragging !== k}
            onMove={(to) => move(k, to)}
            onDragStart={() => setDragging(k)}
            onDragEnter={() => setOver(k)}
            onDragEnd={() => {
              setDragging(null);
              setOver(null);
            }}
            onDrop={() => {
              if (dragging !== null) move(dragging, k);
              setDragging(null);
              setOver(null);
            }}
          />
        ))}
      </ol>
      <p aria-live="polite" className="sr-only">
        {announcement}
      </p>
    </section>
  );
}

function PartRow(props: {
  part: OrderedPart;
  index: number;
  count: number;
  studioReason: boolean;
  disabled: boolean;
  dragging: boolean;
  dropTarget: boolean;
  onMove: (to: number) => void;
  onDragStart: () => void;
  onDragEnter: () => void;
  onDragEnd: () => void;
  onDrop: () => void;
}) {
  const { part: p, index: k, count, studioReason, disabled } = props;
  const notes: string[] = [];
  if (studioReason && k > 0 && p.overlapSeconds > 0) notes.push(`Its first ${p.overlapSeconds.toFixed(1)} s repeat the previous file and are trimmed.`);
  if (studioReason && k > 0 && p.gapSeconds != null && p.gapSeconds >= 2) notes.push(`About ${Math.round(p.gapSeconds)} s weren't recorded before this file.`);
  return (
    <li
      draggable={!disabled}
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", p.name);
        props.onDragStart();
      }}
      onDragEnter={props.onDragEnter}
      onDragOver={(e) => e.preventDefault()}
      onDragEnd={props.onDragEnd}
      onDrop={(e) => {
        e.preventDefault();
        props.onDrop();
      }}
      data-testid="part-row"
      className={`flex items-start gap-3 bg-surface px-3 py-3 first:rounded-t-xl last:rounded-b-xl ${props.dragging ? "opacity-50" : ""} ${props.dropTarget ? "shadow-[inset_0_2px_0_var(--color-brand)]" : ""} ${disabled ? "" : "cursor-grab active:cursor-grabbing"}`}
    >
      <span aria-hidden className="mt-0.5 select-none text-muted">
        ⋮⋮
      </span>
      <span className="mt-px w-5 shrink-0 text-right text-sm font-medium text-muted tabular-nums">{k + 1}</span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="truncate text-sm font-medium" data-testid="part-name">
            {p.name}
          </span>
          <span className="text-xs text-muted tabular-nums">{formatDuration(p.durationSeconds)}</span>
          {studioReason ? <ConfidenceBadge confidence={p.confidence} /> : <span className="rounded-full bg-white/[0.07] px-2 py-0.5 text-xs font-medium text-muted ring-1 ring-line ring-inset">Moved by you</span>}
        </div>
        {studioReason && <p className="mt-1 text-sm text-muted text-pretty">{p.reason}</p>}
        {notes.map((n) => (
          <p key={n} className="mt-1 text-sm text-warn">
            {n}
          </p>
        ))}
      </div>
      <div className="flex shrink-0 gap-1">
        <button type="button" className="btn-secondary px-2 py-1" aria-label={`Move ${p.name} up`} disabled={disabled || k === 0} onClick={() => props.onMove(k - 1)}>
          ↑
        </button>
        <button type="button" className="btn-secondary px-2 py-1" aria-label={`Move ${p.name} down`} disabled={disabled || k === count - 1} onClick={() => props.onMove(k + 1)}>
          ↓
        </button>
      </div>
    </li>
  );
}
