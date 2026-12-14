/**
 * A failure that will recur on every attempt (invalid input, deterministic
 * timeout). The worker records it and does not retry.
 */
export class PermanentJobError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'PermanentJobError';
  }
}

/** A failure that may succeed on a later attempt (dependency unavailable, injected fault). */
export class TransientJobError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'TransientJobError';
  }
}

export function errorCodeOf(err: unknown): string {
  if (err instanceof PermanentJobError || err instanceof TransientJobError) return err.code;
  return 'PROCESSING_ERROR';
}
