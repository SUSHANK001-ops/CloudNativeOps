import type {
  QueueName,
  TaskAttemptDto,
  TaskDetailDto,
  TaskEventDto,
  TaskResultDto,
  TaskSummaryDto,
} from '@taskflow/shared-types';
import type { Task, TaskAttempt, TaskEvent, TaskResult } from './db';

const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);

export function toTaskSummary(task: Task): TaskSummaryDto {
  return {
    id: task.id,
    name: task.name,
    type: task.type,
    status: task.status,
    queue: task.queue as QueueName,
    progress: task.progress,
    progressMessage: task.progressMessage,
    attemptCount: task.attemptCount,
    maxAttempts: task.maxAttempts,
    createdAt: task.createdAt.toISOString(),
    queuedAt: iso(task.queuedAt),
    startedAt: iso(task.startedAt),
    completedAt: iso(task.completedAt),
    durationMs: task.durationMs,
    workerId: task.workerId,
    errorCode: task.errorCode,
    errorMessage: task.errorMessage,
    userId: task.userId,
  };
}

export function toTaskDetail(task: Task & { result?: { id: string } | null }): TaskDetailDto {
  return {
    ...toTaskSummary(task),
    input: task.input,
    inputSizeBytes: task.inputSizeBytes,
    idempotencyKey: task.idempotencyKey,
    updatedAt: task.updatedAt.toISOString(),
    lastHeartbeatAt: iso(task.lastHeartbeatAt),
    hasResult: Boolean(task.result),
  };
}

export function toAttempt(a: TaskAttempt): TaskAttemptDto {
  return {
    id: a.id,
    attemptNumber: a.attemptNumber,
    status: a.status,
    workerId: a.workerId,
    bullJobId: a.bullJobId,
    queuedAt: iso(a.queuedAt),
    startedAt: a.startedAt.toISOString(),
    finishedAt: iso(a.finishedAt),
    durationMs: a.durationMs,
    errorCode: a.errorCode,
    errorMessage: a.errorMessage,
  };
}

export function toEvent(e: TaskEvent): TaskEventDto {
  return {
    id: e.id,
    taskId: e.taskId,
    type: e.type,
    message: e.message,
    metadata: (e.metadata as Record<string, unknown> | null) ?? null,
    createdAt: e.createdAt.toISOString(),
  };
}

export function toResult(r: Omit<TaskResult, 'artifact'>): TaskResultDto {
  return {
    taskId: r.taskId,
    attemptId: r.attemptId,
    summary: r.summary as Record<string, unknown>,
    artifact:
      r.artifactContentType && r.artifactFileName
        ? {
            contentType: r.artifactContentType,
            fileName: r.artifactFileName,
            sizeBytes: r.artifactSizeBytes ?? 0,
            sha256: r.artifactSha256 ?? '',
          }
        : null,
    createdAt: r.createdAt.toISOString(),
  };
}
