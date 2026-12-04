/**
 * A failure that will repeat on every attempt (a clip ffmpeg cannot decode, a silent sermon), so the job fails
 * at once instead of re-running a long pipeline only to fail the same way.
 */
export class NonRetryableError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "NonRetryableError";
  }
}
