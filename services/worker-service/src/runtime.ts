import os from 'node:os';
import { UnrecoverableError, Worker, type Job } from 'bullmq';
import type { Redis } from 'ioredis';
import {
  QUEUE_PREFIX,
  WORKER_REGISTRY_KEY,
  workerHeartbeatKey,
  type QueueJobPayload,
  type QueueName,
  type WorkerHeartbeat,
  type WorkerRuntimeStatus,
} from '@taskflow/shared-types';
import type { Logger } from '@taskflow/shared-utils';
import { PermanentJobError, errorCodeOf } from './errors';
import { PROCESSORS, type Processor } from './processors';
import { TaskServiceError, type TaskServiceClient } from './task-client';
import type { WorkerMetrics } from './metrics';

export interface RuntimeOptions {
  workerId: string;
  version: string;
  queues: QueueName[];
  concurrency: number;
  lockDurationMs: number;
  stalledIntervalMs: number;
  maxStalledCount: number;
  heartbeatIntervalMs: number;
  /** Minimum interval between progress reports to task-service. */
  progressThrottleMs?: number;
  /** Interval at which a running job re-sends progress as a liveness heartbeat. */
  jobHeartbeatMs?: number;
}

export interface JobOutcome {
  outcome: 'succeeded' | 'skipped' | 'stale';
  reason?: string;
}

/**
 * Stateless job consumer. All state lives in Redis (queue, heartbeats) and
 * PostgreSQL (via task-service), so any number of replicas can run.
 */
export class WorkerRuntime {
  private workers: Worker<QueueJobPayload, JobOutcome>[] = [];
  private status: WorkerRuntimeStatus = 'starting';
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private readonly startedAt = new Date().toISOString();
  private readonly finishedAt: number[] = [];
  private readonly aborts = new Set<AbortController>();
  private active = 0;
  private completed = 0;
  private failed = 0;
  private totalProcessingMs = 0;

  constructor(
    private readonly deps: {
      options: RuntimeOptions;
      /** Creates a dedicated blocking connection per BullMQ Worker. */
      createConnection: () => Redis;
      redis: Redis;
      client: TaskServiceClient;
      logger: Logger;
      metrics: WorkerMetrics;
      processors?: Partial<Record<keyof typeof PROCESSORS, Processor>>;
    },
  ) {}

  get workerId(): string {
    return this.deps.options.workerId;
  }

  isRunning(): boolean {
    return this.workers.length > 0 && this.workers.every((w) => w.isRunning()) && this.status !== 'draining' && this.status !== 'stopped';
  }

  async start(): Promise<void> {
    const { options } = this.deps;
    for (const queue of options.queues) {
      const worker = new Worker<QueueJobPayload, JobOutcome>(queue, (job, token) => this.handle(queue, job, token), {
        connection: this.deps.createConnection(),
        prefix: QUEUE_PREFIX,
        concurrency: options.concurrency,
        lockDuration: options.lockDurationMs,
        stalledInterval: options.stalledIntervalMs,
        maxStalledCount: options.maxStalledCount,
        autorun: true,
      });
      worker.on('error', (err) => this.deps.logger.error({ err, queue }, 'BullMQ worker error'));
      worker.on('stalled', (jobId) => this.deps.logger.warn({ jobId, queue }, 'Job stalled; it will be redelivered'));
      this.workers.push(worker);
    }
    await Promise.all(this.workers.map((w) => w.waitUntilReady()));
    this.status = 'idle';
    this.deps.metrics.workerUp.set(1);
    await this.publishHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      this.publishHeartbeat().catch((err) => this.deps.logger.warn({ err: (err as Error).message }, 'Heartbeat failed'));
    }, options.heartbeatIntervalMs);
    this.deps.logger.info({ workerId: options.workerId, queues: options.queues, concurrency: options.concurrency }, 'Worker started');
  }

  private async handle(queue: QueueName, job: Job<QueueJobPayload, JobOutcome>, _token?: string): Promise<JobOutcome> {
    const { client, logger, metrics, options } = this.deps;
    const { taskId, type } = job.data;
    const requestId = job.id ?? taskId;
    const log = logger.child({ taskId, jobId: job.id, queue, type, bullAttempt: job.attemptsMade + 1 });

    const start = await client.start(taskId, { workerId: options.workerId, bullJobId: job.id!, bullAttempt: job.attemptsMade }, requestId);
    if (!start.proceed) {
      log.info({ reason: start.reason }, 'Job skipped');
      metrics.jobsProcessed.inc({ queue, type, outcome: 'skipped' });
      return { outcome: 'skipped', reason: start.reason };
    }

    this.active += 1;
    this.status = 'busy';
    metrics.activeJobs.inc({ queue });
    const abort = new AbortController();
    this.aborts.add(abort);
    const began = performance.now();
    let lastSent = 0;
    let lastProgress = 0;
    let lastMessage: string | undefined;
    let stale = false;

    const sendProgress = (force = false) => {
      const now = Date.now();
      if (!force && now - lastSent < (options.progressThrottleMs ?? 500)) return;
      lastSent = now;
      void job.updateProgress(lastProgress).catch(() => undefined);
      client.progress(taskId, { attemptId: start.attemptId, progress: lastProgress, message: lastMessage }, requestId).catch((err) => {
        if (err instanceof TaskServiceError && err.isStaleAttempt) {
          stale = true;
          abort.abort();
        }
      });
    };
    const keepAlive = setInterval(() => sendProgress(true), options.jobHeartbeatMs ?? 10_000);

    log.info({ attemptId: start.attemptId, attemptNumber: start.attemptNumber }, 'Job started');
    try {
      const processor = this.deps.processors?.[start.type] ?? PROCESSORS[start.type];
      const output = await processor(start.input, {
        attemptNumber: start.attemptNumber,
        signal: abort.signal,
        progress: (percent, message) => {
          lastProgress = percent;
          lastMessage = message;
          sendProgress();
        },
      });
      const durationMs = Math.round(performance.now() - began);
      if (stale) throw new TaskServiceError(409, 'STALE_ATTEMPT', 'Attempt superseded during execution');
      await client.complete(taskId, { attemptId: start.attemptId, durationMs, summary: output.summary, artifact: output.artifact }, requestId);
      this.record(durationMs, true);
      metrics.jobsProcessed.inc({ queue, type, outcome: 'succeeded' });
      metrics.jobDuration.observe({ queue, type, outcome: 'succeeded' }, durationMs / 1000);
      log.info({ durationMs }, 'Job completed');
      return { outcome: 'succeeded' };
    } catch (err) {
      const durationMs = Math.round(performance.now() - began);
      if (err instanceof TaskServiceError && err.isStaleAttempt) {
        // Another worker now owns this task. Discard our work without touching state.
        log.warn('Attempt is stale; result discarded');
        metrics.jobsProcessed.inc({ queue, type, outcome: 'stale' });
        return { outcome: 'stale' };
      }
      const permanent = err instanceof PermanentJobError;
      const allowed = job.opts.attempts ?? 1;
      const willRetry = !permanent && job.attemptsMade + 1 < allowed;
      const backoff = typeof job.opts.backoff === 'object' ? (job.opts.backoff.delay ?? 0) : (job.opts.backoff ?? 0);
      const nextRetryDelayMs = willRetry ? backoff * 2 ** job.attemptsMade : undefined;
      const message = (err as Error).message ?? String(err);
      this.record(durationMs, false);
      metrics.jobsProcessed.inc({ queue, type, outcome: willRetry ? 'retried' : 'failed' });
      metrics.jobDuration.observe({ queue, type, outcome: 'failed' }, durationMs / 1000);
      log.warn({ err: message, code: errorCodeOf(err), permanent, willRetry, nextRetryDelayMs }, 'Job attempt failed');

      try {
        await client.fail(
          taskId,
          { attemptId: start.attemptId, durationMs, errorCode: errorCodeOf(err), errorMessage: message, retryable: !permanent, willRetry, nextRetryDelayMs },
          requestId,
        );
      } catch (reportErr) {
        if (reportErr instanceof TaskServiceError && reportErr.isStaleAttempt) return { outcome: 'stale' };
        log.error({ err: reportErr }, 'Could not report failure to task-service');
      }
      if (!willRetry) throw new UnrecoverableError(message);
      throw err;
    } finally {
      clearInterval(keepAlive);
      this.aborts.delete(abort);
      this.active -= 1;
      metrics.activeJobs.dec({ queue });
      if (this.active === 0 && this.status === 'busy') this.status = 'idle';
    }
  }

  private record(durationMs: number, ok: boolean): void {
    if (ok) this.completed += 1;
    else this.failed += 1;
    this.totalProcessingMs += durationMs;
    const now = Date.now();
    this.finishedAt.push(now);
    while (this.finishedAt.length && this.finishedAt[0]! < now - 60_000) this.finishedAt.shift();
  }

  snapshot(): WorkerHeartbeat {
    const now = Date.now();
    while (this.finishedAt.length && this.finishedAt[0]! < now - 60_000) this.finishedAt.shift();
    return {
      workerId: this.deps.options.workerId,
      hostname: os.hostname(),
      pid: process.pid,
      version: this.deps.options.version,
      status: this.status,
      queues: this.deps.options.queues,
      concurrency: this.deps.options.concurrency,
      activeJobs: this.active,
      completedJobs: this.completed,
      failedJobs: this.failed,
      totalProcessingMs: this.totalProcessingMs,
      jobsLastMinute: this.finishedAt.length,
      startedAt: this.startedAt,
      lastHeartbeatAt: new Date(now).toISOString(),
      memoryRssBytes: process.memoryUsage.rss(),
    };
  }

  async publishHeartbeat(): Promise<void> {
    const hb = this.snapshot();
    await this.deps.redis
      .multi()
      .set(workerHeartbeatKey(hb.workerId), JSON.stringify(hb), 'PX', 3_600_000)
      .zadd(WORKER_REGISTRY_KEY, Date.now(), hb.workerId)
      .exec();
  }

  /**
   * Stops taking new jobs and waits for active ones. If the deadline passes,
   * running processors are aborted and the workers are force-closed. BullMQ
   * then sees the lock expire and redelivers those jobs to another replica.
   */
  async stop(timeoutMs: number): Promise<{ forced: boolean }> {
    if (this.status === 'stopped') return { forced: false };
    this.status = 'draining';
    this.deps.metrics.workerUp.set(0);
    await this.publishHeartbeat().catch(() => undefined);
    let forced = false;
    const graceful = Promise.all(this.workers.map((w) => w.close()));
    const timedOut = await Promise.race([
      graceful.then(() => false),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(true), timeoutMs).unref()),
    ]);
    if (timedOut) {
      forced = true;
      this.deps.logger.warn({ activeJobs: this.active }, 'Drain deadline reached; aborting active jobs');
      for (const a of this.aborts) a.abort();
      await Promise.all(this.workers.map((w) => w.close(true)));
    }
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.status = 'stopped';
    await this.publishHeartbeat().catch(() => undefined);
    return { forced };
  }
}
