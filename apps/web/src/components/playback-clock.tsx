import NumberFlow, { NumberFlowGroup } from "@number-flow/react";
import { clockParts, formatClock } from "../lib/format";

/**
 * The ticking "0:07.3 / 0:32.5" under a player. The current time always shows its tenth, uses tabular figures and
 * sits in a box as wide as the clip's length, so neither it nor anything after it moves while it plays.
 */
export function PlaybackClock({ seconds, total }: { seconds: number; total: number }) {
  const hours = total >= 3600;
  const now = Math.min(Math.max(0, seconds), Math.max(0, total));
  const p = clockParts(now, hours);
  const width = `${formatClock(total, hours).length}ch`;
  return (
    <span className="inline-flex items-baseline font-mono text-sm tabular-nums" data-testid="playback-clock">
      <span className="sr-only">
        {formatClock(now, hours)} of {formatClock(total, hours)}
      </span>
      <span aria-hidden className="inline-flex shrink-0 justify-end overflow-hidden" style={{ width, minWidth: width }} data-testid="playback-clock-now">
        <NumberFlowGroup>
          {hours && <NumberFlow value={p.h} suffix=":" />}
          <NumberFlow value={p.m} format={{ minimumIntegerDigits: hours ? 2 : 1 }} />
          <NumberFlow value={p.s} prefix=":" format={{ minimumIntegerDigits: 2 }} />
          <NumberFlow value={p.t} prefix="." />
        </NumberFlowGroup>
      </span>
      <span aria-hidden className="text-faint whitespace-pre"> / {formatClock(total, hours)}</span>
    </span>
  );
}
