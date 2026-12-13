import type { JoinResult, OrderPartsInput, PartsOrder } from "@studio/shared";

export interface RecordingPart {
  uploadId: string;
  name: string;
  lastModifiedMs: number;
}

export interface JoinSteps {
  order: (parts: OrderPartsInput["parts"]) => Promise<PartsOrder>;
  join: (joinId: string, uploadIds: string[]) => Promise<JoinResult>;
  /** Called between the two, so the page can show "Joining the files". */
  onOrdered?: (order: PartsOrder) => void;
}

/**
 * A recording the camera split into several uploaded files, made into one: Studio finds the order and joins
 * the files in it, without asking. The pastor can't check an order by eye anyway, and the detection has not
 * got one wrong, so a confirm step would only be a blind click.
 *
 * `joinId` makes a retry return the file the first attempt joined (the API is idempotent per join id).
 */
export async function joinRecording(parts: RecordingPart[], joinId: string, steps: JoinSteps): Promise<JoinResult> {
  const detected = await steps.order(parts.map((p) => ({ uploadId: p.uploadId, name: p.name, lastModifiedMs: p.lastModifiedMs })));
  steps.onOrdered?.(detected);
  return steps.join(
    joinId,
    detected.parts.map((p) => p.uploadId),
  );
}
