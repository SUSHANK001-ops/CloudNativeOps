import type { AttemptStatus, QueueName, TaskEventType, TaskStatus, TaskType } from './tasks';
import type { WorkerRuntimeStatus } from './queue';

export const USER_ROLES = ['USER', 'ADMIN'] as const;
export type UserRole = (typeof USER_ROLES)[number];

/** Claims carried in the access token. */
export interface AccessTokenClaims {
  sub: string;
  email: string;
  role: UserRole;
  type: 'access';
}

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    requestId?: string;
    details?: unknown;
  };
}

export interface UserDto {
  id: string;
  email: string;
  displayName: string;
  role: UserRole;
  createdAt: string;
  lastLoginAt: string | null;
}

export interface AuthResponse {
  user: UserDto;
  accessToken: string;
  accessTokenExpiresAt: string;
}

export interface SessionDto {
  familyId: string;
  createdAt: string;
  lastUsedAt: string;
  expiresAt: string;
  userAgent: string | null;
  current: boolean;
}

export interface Paginated<T> {
  data: T[];
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
}

export interface TaskSummaryDto {
  id: string;
  name: string | null;
  type: TaskType;
  status: TaskStatus;
  queue: QueueName;
  progress: number;
  progressMessage: string | null;
  attemptCount: number;
  maxAttempts: number;
  createdAt: string;
  queuedAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  durationMs: number | null;
  workerId: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  userId: string;
}

export interface TaskDetailDto extends TaskSummaryDto {
  input: unknown;
  inputSizeBytes: number;
  idempotencyKey: string | null;
  updatedAt: string;
  lastHeartbeatAt: string | null;
  hasResult: boolean;
}

export interface TaskAttemptDto {
  id: string;
  attemptNumber: number;
  status: AttemptStatus;
  workerId: string;
  bullJobId: string;
  queuedAt: string | null;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  errorCode: string | null;
  errorMessage: string | null;
}

export interface TaskEventDto {
  id: string;
  taskId: string;
  type: TaskEventType;
  message: string;
  metadata: Record<string, unknown> | null;
  createdAt: string;
}

export interface TaskResultDto {
  taskId: string;
  attemptId: string;
  summary: Record<string, unknown>;
  artifact: {
    contentType: string;
    fileName: string;
    sizeBytes: number;
    sha256: string;
  } | null;
  createdAt: string;
}

export interface TaskStatsDto {
  total: number;
  byStatus: Record<TaskStatus, number>;
  byType: Record<TaskType, number>;
  successRate: number | null;
  averageDurationMs: number | null;
  p95DurationMs: number | null;
  window: { completed24h: number; failed24h: number };
}

export interface QueueStatsDto {
  name: QueueName;
  waiting: number;
  active: number;
  delayed: number;
  paused: boolean;
  completed24h: number;
  failed24h: number;
  /** Jobs finished per minute over the trailing 5 minutes. */
  processingRatePerMin: number;
  averageWaitMs: number | null;
  workerCount: number;
}

export interface WorkerDto {
  workerId: string;
  hostname: string;
  status: WorkerRuntimeStatus | 'unresponsive';
  queues: QueueName[];
  concurrency: number;
  activeJobs: number;
  completedJobs: number;
  failedJobs: number;
  jobsLastMinute: number;
  averageExecutionMs: number | null;
  startedAt: string;
  lastHeartbeatAt: string;
  memoryRssBytes: number;
  version: string;
}

export interface TimeSeriesPoint {
  t: string;
  [series: string]: number | string | null;
}

export interface TimeSeriesResponse {
  range: string;
  bucketSeconds: number;
  points: TimeSeriesPoint[];
}
