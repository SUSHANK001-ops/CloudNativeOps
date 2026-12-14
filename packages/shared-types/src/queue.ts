import type { QueueName, TaskType } from './tasks';

/**
 * Message placed on BullMQ. The task input is deliberately not included:
 * PostgreSQL stays the single source of truth, and Redis never holds user data.
 */
export interface QueueJobPayload {
  taskId: string;
  type: TaskType;
  enqueueSequence: number;
  enqueuedAt: string;
}

/** Deterministic job ID so that publishing the same outbox event twice is a no-op. */
export function buildJobId(taskId: string, enqueueSequence: number): string {
  return `task_${taskId}_${enqueueSequence}`;
}

export const QUEUE_PREFIX = 'taskflow';
export const WORKER_REGISTRY_KEY = 'taskflow:workers';
export const workerHeartbeatKey = (workerId: string): string => `taskflow:worker:${workerId}`;
export const queueDepthSeriesKey = (queue: QueueName): string => `taskflow:metrics:queue-depth:${queue}`;

export type WorkerRuntimeStatus = 'starting' | 'idle' | 'busy' | 'draining' | 'stopped';

/** Heartbeat document written by each worker replica to Redis. */
export interface WorkerHeartbeat {
  workerId: string;
  hostname: string;
  pid: number;
  version: string;
  status: WorkerRuntimeStatus;
  queues: QueueName[];
  concurrency: number;
  activeJobs: number;
  completedJobs: number;
  failedJobs: number;
  totalProcessingMs: number;
  /** Jobs finished (success or failure) in the trailing 60 seconds. */
  jobsLastMinute: number;
  startedAt: string;
  lastHeartbeatAt: string;
  memoryRssBytes: number;
}

// ---------------------------------------------------------------------------
// Internal API contract between worker-service and task-service.
// ---------------------------------------------------------------------------
export interface StartAttemptRequest {
  workerId: string;
  bullJobId: string;
  bullAttempt: number;
}

export type StartAttemptResponse =
  | { proceed: false; reason: string }
  | {
      proceed: true;
      attemptId: string;
      attemptNumber: number;
      type: TaskType;
      input: unknown;
    };

export interface ProgressRequest {
  attemptId: string;
  progress: number;
  message?: string;
}

export interface ResultArtifact {
  base64: string;
  contentType: 'application/pdf' | 'application/gzip' | 'application/json';
  fileName: string;
}

export interface CompleteAttemptRequest {
  attemptId: string;
  durationMs: number;
  summary: Record<string, unknown>;
  artifact?: ResultArtifact;
}

export interface FailAttemptRequest {
  attemptId: string;
  durationMs: number;
  errorCode: string;
  errorMessage: string;
  retryable: boolean;
  willRetry: boolean;
  nextRetryDelayMs?: number;
}

export const INTERNAL_TOKEN_HEADER = 'x-internal-token';
