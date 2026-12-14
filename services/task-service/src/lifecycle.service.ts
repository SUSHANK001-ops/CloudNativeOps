import { createHash } from 'node:crypto';
import {
  ERROR_CODES,
  buildJobId,
  canTransition,
  type CompleteAttemptRequest,
  type FailAttemptRequest,
  type ProgressRequest,
  type StartAttemptRequest,
  type StartAttemptResponse,
  type TaskStatus,
} from '@taskflow/shared-types';
import { AppError, type Logger } from '@taskflow/shared-utils';
import { Prisma, prisma, type Task } from './db';
import type { TaskMetrics } from './metrics';

type Tx = Prisma.TransactionClient;

export const MAX_ARTIFACT_BYTES = 10 * 1024 * 1024;

/** Locks the task row for the rest of the transaction so that lifecycle calls for one task are serialised. */
async function lockTask(tx: Tx, taskId: string): Promise<Task | null> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM tasks WHERE id = ${taskId}::uuid FOR UPDATE`;
  if (rows.length === 0) return null;
  return tx.task.findUnique({ where: { id: taskId } });
}

function assertTransition(from: TaskStatus, to: TaskStatus): void {
  if (!canTransition(from, to)) {
    throw AppError.conflict(`Invalid transition ${from} -> ${to}`, ERROR_CODES.INVALID_TRANSITION, { from, to });
  }
}

const staleAttempt = () => AppError.conflict('Attempt is no longer current for this task', ERROR_CODES.STALE_ATTEMPT);

/**
 * Applies worker-reported lifecycle changes. Every method is safe to call more
 * than once with the same arguments, which covers HTTP retries from workers and
 * duplicate BullMQ deliveries.
 */
export class LifecycleService {
  constructor(private readonly deps: { logger: Logger; metrics: TaskMetrics }) {}

  async start(taskId: string, req: StartAttemptRequest): Promise<StartAttemptResponse> {
    const outcome = await prisma.$transaction(async (tx) => {
      const task = await lockTask(tx, taskId);
      if (!task) return { proceed: false as const, reason: 'task_not_found' };
      if (req.bullJobId !== buildJobId(task.id, task.enqueueSequence)) {
        return { proceed: false as const, reason: 'superseded_job' };
      }
      if (task.status !== 'PENDING' && task.status !== 'PROCESSING') {
        return { proceed: false as const, reason: `task_${task.status.toLowerCase()}` };
      }

      if (task.status === 'PROCESSING' && task.currentAttemptId) {
        // The previous holder of this job stopped renewing its lock (crash or
        // shutdown) and BullMQ redelivered the job. Close the old attempt.
        await tx.taskAttempt.updateMany({
          where: { id: task.currentAttemptId, status: 'RUNNING' },
          data: { status: 'ABANDONED', finishedAt: new Date(), errorCode: 'WORKER_LOST', errorMessage: 'Job lock expired; reclaimed by another worker' },
        });
        await tx.taskEvent.create({
          data: { taskId, type: 'ATTEMPT_ABANDONED', message: `Attempt by ${task.workerId ?? 'unknown worker'} abandoned; job reclaimed`, metadata: { previousWorker: task.workerId } },
        });
      }
      assertTransition(task.status, 'PROCESSING');

      const now = new Date();
      const attemptNumber = task.attemptCount + 1;
      const attempt = await tx.taskAttempt.create({
        data: { taskId, attemptNumber, workerId: req.workerId, bullJobId: req.bullJobId, queue: task.queue, queuedAt: task.queuedAt, startedAt: now },
      });
      await tx.task.update({
        where: { id: taskId },
        data: {
          status: 'PROCESSING',
          attemptCount: attemptNumber,
          currentAttemptId: attempt.id,
          workerId: req.workerId,
          startedAt: task.startedAt ?? now,
          lastHeartbeatAt: now,
          progress: 0,
          progressMessage: 'Started',
        },
      });
      await tx.taskEvent.create({
        data: { taskId, type: 'STARTED', message: `Attempt ${attemptNumber} started on ${req.workerId}`, metadata: { attemptNumber, workerId: req.workerId } },
      });
      return { proceed: true as const, attemptId: attempt.id, attemptNumber, type: task.type, input: task.input };
    });
    if (outcome.proceed) this.deps.metrics.taskTransitions.inc({ type: outcome.type, to: 'PROCESSING' });
    return outcome;
  }

  async progress(taskId: string, req: ProgressRequest): Promise<void> {
    const changed = await prisma.task.updateMany({
      where: { id: taskId, status: 'PROCESSING', currentAttemptId: req.attemptId },
      data: {
        progress: Math.max(0, Math.min(100, Math.round(req.progress))),
        progressMessage: req.message?.slice(0, 200) ?? null,
        lastHeartbeatAt: new Date(),
      },
    });
    if (changed.count === 0) throw staleAttempt();
  }

  async complete(taskId: string, req: CompleteAttemptRequest): Promise<void> {
    let artifact: Buffer | null = null;
    if (req.artifact) {
      artifact = Buffer.from(req.artifact.base64, 'base64');
      if (artifact.length > MAX_ARTIFACT_BYTES) throw new AppError(413, ERROR_CODES.PAYLOAD_TOO_LARGE, 'Result artifact exceeds the size limit');
    }

    const task = await prisma.$transaction(async (tx) => {
      const current = await lockTask(tx, taskId);
      if (!current) throw AppError.notFound('Task not found');
      if (current.status === 'COMPLETED') {
        const existing = await tx.taskResult.findUnique({ where: { taskId }, select: { attemptId: true } });
        if (existing?.attemptId === req.attemptId) return null; // duplicate call, already applied
        throw staleAttempt();
      }
      if (current.status !== 'PROCESSING' || current.currentAttemptId !== req.attemptId) throw staleAttempt();
      assertTransition(current.status, 'COMPLETED');

      const now = new Date();
      await tx.taskResult.create({
        data: {
          taskId,
          attemptId: req.attemptId,
          summary: req.summary as Prisma.InputJsonValue,
          artifact,
          artifactContentType: req.artifact?.contentType ?? null,
          artifactFileName: req.artifact?.fileName ?? null,
          artifactSizeBytes: artifact?.length ?? null,
          artifactSha256: artifact ? createHash('sha256').update(artifact).digest('hex') : null,
        },
      });
      await tx.taskAttempt.update({ where: { id: req.attemptId }, data: { status: 'SUCCEEDED', finishedAt: now, durationMs: req.durationMs } });
      const updated = await tx.task.update({
        where: { id: taskId },
        data: {
          status: 'COMPLETED',
          progress: 100,
          progressMessage: 'Completed',
          completedAt: now,
          durationMs: req.durationMs,
          errorCode: null,
          errorMessage: null,
          lastHeartbeatAt: now,
        },
      });
      await tx.taskEvent.create({
        data: { taskId, type: 'COMPLETED', message: `Completed in ${req.durationMs} ms`, metadata: { attemptId: req.attemptId, durationMs: req.durationMs } },
      });
      return updated;
    });
    if (task) this.deps.metrics.taskTransitions.inc({ type: task.type, to: 'COMPLETED' });
  }

  async fail(taskId: string, req: FailAttemptRequest): Promise<{ status: TaskStatus }> {
    const result = await prisma.$transaction(async (tx) => {
      const current = await lockTask(tx, taskId);
      if (!current) throw AppError.notFound('Task not found');
      if (current.currentAttemptId !== req.attemptId) throw staleAttempt();
      if (current.status !== 'PROCESSING') {
        const attempt = await tx.taskAttempt.findUnique({ where: { id: req.attemptId } });
        if (attempt?.status === 'FAILED') return { task: current, applied: false }; // duplicate call
        throw staleAttempt();
      }

      const now = new Date();
      const target: TaskStatus = req.willRetry ? 'PENDING' : 'FAILED';
      assertTransition(current.status, target);
      const errorMessage = req.errorMessage.slice(0, 2000);
      await tx.taskAttempt.update({
        where: { id: req.attemptId },
        data: { status: 'FAILED', finishedAt: now, durationMs: req.durationMs, errorCode: req.errorCode.slice(0, 64), errorMessage },
      });
      const task = await tx.task.update({
        where: { id: taskId },
        data: req.willRetry
          ? {
              status: 'PENDING',
              progress: 0,
              progressMessage: 'Waiting for retry',
              errorCode: req.errorCode.slice(0, 64),
              errorMessage,
              queuedAt: new Date(now.getTime() + (req.nextRetryDelayMs ?? 0)),
              lastHeartbeatAt: now,
            }
          : {
              status: 'FAILED',
              progressMessage: 'Failed',
              errorCode: req.errorCode.slice(0, 64),
              errorMessage,
              completedAt: now,
              durationMs: req.durationMs,
              lastHeartbeatAt: now,
            },
      });
      await tx.taskEvent.create({
        data: req.willRetry
          ? {
              taskId,
              type: 'RETRY_SCHEDULED',
              message: `Attempt ${current.attemptCount} failed; retry in ${Math.round((req.nextRetryDelayMs ?? 0) / 1000)} s`,
              metadata: { errorCode: req.errorCode, delayMs: req.nextRetryDelayMs ?? 0 },
            }
          : {
              taskId,
              type: 'FAILED',
              message: req.retryable ? `Failed after ${current.attemptCount} attempts: ${errorMessage.slice(0, 300)}` : `Permanent failure: ${errorMessage.slice(0, 300)}`,
              metadata: { errorCode: req.errorCode, retryable: req.retryable },
            },
      });
      return { task, applied: true };
    });
    if (result.applied) this.deps.metrics.taskTransitions.inc({ type: result.task.type, to: result.task.status });
    return { status: result.task.status };
  }
}
