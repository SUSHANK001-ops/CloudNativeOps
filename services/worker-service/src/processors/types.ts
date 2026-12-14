import type { ResultArtifact } from '@taskflow/shared-types';

export interface ProcessorContext {
  /** Reports progress 0-100. Calls are throttled by the caller. */
  progress: (percent: number, message?: string) => void;
  attemptNumber: number;
  /** Aborted when the worker is force-stopped. */
  signal: AbortSignal;
}

export interface ProcessorOutput {
  summary: Record<string, unknown>;
  artifact?: ResultArtifact;
}
