import { buildJobId, type QueueName } from '@taskflow/shared-types';
import type { Logger } from '@taskflow/shared-utils';
import { prisma } from './db';
import type { TaskQueues } from './queue';
import { writeEnqueueOutbox } from './tasks.service';
import type { TaskMetrics } from './metrics';

/** Arbitrary constant identifying the reconciler's PostgreSQL advisory lock. */
const RECONCILER_LOCK_KEY = 482_901_337;
const HEALTHY_PENDING_STATES = new Set(['waiting', 'delayed', 'active', 'prioritized', 'waiting-children']);

/**
 * Repairs drift between PostgreSQL and Redis that the outbox cannot prevent:
 *
 * - PENDING task whose job is missing from Redis (for example after Redis data
 *   loss): a new enqueue sequence is written to the outbox.
 * - PROCESSING task whose worker died and whose job is no longer recoverable
 *   (BullMQ exhausted its stalled-job retries, or the job vanished): the
 *   attempt is abandoned and the task is marked FAILED so the user can retry.
 *
 * Only one replica reconciles at a time (transaction-scoped advisory lock).
 */
export class Reconciler {
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly deps: {
      queues: TaskQueues;
      logger: Logger;
      metrics: TaskMetrics;
      intervalMs: number;
      pendingAfterMs: number;
      heartbeatStaleMs: number;
      onOutboxWrite?: () => void;
    },
  ) {}

  start(): void {
    this.timer = setInterval(() => {
      this.runOnce().catch((err) => this.deps.logger.error({ err }, 'Reconciler iteration failed'));
    }, this.deps.intervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private async jobState(queue: QueueName, jobId: string): Promise<string> {
    const job = await this.deps.queues[queue].getJob(jobId);
    if (!job) return 'missing';
    return job.getState();
  }

  async runOnce(): Promise<{ requeued: number; markedLost: number }> {
    // The lock is transaction-scoped: it is held on one pooled connection for as
    // long as this transaction stays open and is released automatically, even
    // if the process crashes. The repair work itself runs on other connections.
    return prisma.$transaction(
      async (tx) => {
        const lock = await tx.$queryRaw<Array<{ locked: boolean }>>`SELECT pg_try_advisory_xact_lock(${RECONCILER_LOCK_KEY}::bigint) AS locked`;
        if (!lock[0]?.locked) return { requeued: 0, markedLost: 0 };
        const unpublished = await prisma.outboxEvent.count({ where: { publishedAt: null } });
        this.deps.metrics.outboxLag.set(unpublished);
        const requeued = await this.reconcilePending();
        const markedLost = await this.reconcileProcessing();
        if (requeued || markedLost) this.deps.logger.info({ requeued, markedLost }, 'Reconciler repaired task state');
        return { requeued, markedLost };
      },
      { timeout: 120_000, maxWait: 10_000 },
    );
  }

  private async reconcilePending(): Promise<number> {
    const cutoff = new Date(Date.now() - this.deps.pendingAfterMs);
    const candidates = await prisma.task.findMany({
      where: { status: 'PENDING', updatedAt: { lt: cutoff }, outboxEvents: { none: { publishedAt: null } } },
      orderBy: { updatedAt: 'asc' },
      take: 100,
    });
    let count = 0;
    for (const task of candidates) {
      const state = await this.jobState(task.queue as QueueName, buildJobId(task.id, task.enqueueSequence));
      if (HEALTHY_PENDING_STATES.has(state)) continue;
      const done = await prisma.$transaction(async (tx) => {
        const changed = await tx.task.updateMany({
          where: { id: task.id, status: 'PENDING', enqueueSequence: task.enqueueSequence },
          data: { enqueueSequence: { increment: 1 }, queuedAt: new Date() },
        });
        if (changed.count === 0) return false;
        const fresh = await tx.task.findUniqueOrThrow({ where: { id: task.id } });
        await writeEnqueueOutbox(tx, fresh);
        await tx.taskEvent.create({
          data: { taskId: task.id, type: 'REQUEUED', message: `Queue job was ${state}; task re-enqueued by reconciler`, metadata: { previousJobState: state } },
        });
        return true;
      });
      if (done) {
        count += 1;
        this.deps.metrics.reconcilerActions.inc({ action: 'requeue' });
      }
    }
    if (count) this.deps.onOutboxWrite?.();
    return count;
  }

  private async reconcileProcessing(): Promise<number> {
    const cutoff = new Date(Date.now() - this.deps.heartbeatStaleMs);
    const candidates = await prisma.task.findMany({
      where: { status: 'PROCESSING', OR: [{ lastHeartbeatAt: { lt: cutoff } }, { lastHeartbeatAt: null }] },
      take: 100,
    });
    let count = 0;
    for (const task of candidates) {
      const state = await this.jobState(task.queue as QueueName, buildJobId(task.id, task.enqueueSequence));
      // Active: a worker still holds the lock. Waiting/delayed: BullMQ will redeliver it.
      if (HEALTHY_PENDING_STATES.has(state)) continue;
      const done = await prisma.$transaction(async (tx) => {
        const changed = await tx.task.updateMany({
          where: { id: task.id, status: 'PROCESSING', currentAttemptId: task.currentAttemptId },
          data: {
            status: 'FAILED',
            errorCode: 'WORKER_LOST',
            errorMessage: 'The worker processing this task stopped and the job could not be recovered',
            completedAt: new Date(),
            progressMessage: 'Failed',
          },
        });
        if (changed.count === 0) return false;
        if (task.currentAttemptId) {
          await tx.taskAttempt.updateMany({
            where: { id: task.currentAttemptId, status: 'RUNNING' },
            data: { status: 'ABANDONED', finishedAt: new Date(), errorCode: 'WORKER_LOST', errorMessage: 'No heartbeat and job not recoverable' },
          });
        }
        await tx.taskEvent.create({
          data: { taskId: task.id, type: 'WORKER_LOST', message: `No heartbeat from ${task.workerId ?? 'worker'}; job state ${state}. Marked failed.`, metadata: { jobState: state } },
        });
        return true;
      });
      if (done) {
        count += 1;
        this.deps.metrics.reconcilerActions.inc({ action: 'mark_worker_lost' });
      }
    }
    return count;
  }
}
