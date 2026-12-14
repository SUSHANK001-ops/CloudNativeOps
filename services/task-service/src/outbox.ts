import { buildJobId, type QueueJobPayload } from '@taskflow/shared-types';
import { withTimeout, type Logger } from '@taskflow/shared-utils';
import { prisma } from './db';
import { jobOptions, type TaskQueues } from './queue';
import { OUTBOX_ENQUEUE, type EnqueuePayload } from './tasks.service';
import type { TaskMetrics } from './metrics';

const BATCH_SIZE = 50;

/**
 * Publishes outbox rows to BullMQ.
 *
 * Rows are claimed with FOR UPDATE SKIP LOCKED, so several task-service
 * replicas can relay concurrently without publishing the same row at once.
 * If the process dies after `queue.add` but before the row is marked
 * published, the row is published again later. The deterministic job ID makes
 * that second publish a no-op in BullMQ, so delivery is effectively once per
 * enqueue sequence.
 */
export class OutboxRelay {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private pending = false;
  private stopped = false;
  private inFlight: Promise<void> | null = null;

  constructor(
    private readonly deps: { queues: TaskQueues; logger: Logger; metrics: TaskMetrics; pollIntervalMs: number; backoffBaseMs: number },
  ) {}

  start(): void {
    this.stopped = false;
    const loop = () => {
      if (this.stopped) return;
      this.timer = setTimeout(() => {
        void this.runOnce().finally(loop);
      }, this.deps.pollIntervalMs);
    };
    loop();
  }

  /** Requests an immediate drain, used right after a task is written. */
  trigger(): void {
    if (this.stopped) return;
    if (this.running) {
      this.pending = true;
      return;
    }
    void this.runOnce();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    await this.inFlight;
  }

  async runOnce(): Promise<number> {
    if (this.running) {
      this.pending = true;
      return 0;
    }
    this.running = true;
    let total = 0;
    const work = (async () => {
      try {
        do {
          this.pending = false;
          let published: number;
          do {
            published = await this.publishBatch();
            total += published;
          } while (published === BATCH_SIZE && !this.stopped);
        } while (this.pending && !this.stopped);
      } catch (err) {
        this.deps.logger.error({ err }, 'Outbox relay iteration failed');
      } finally {
        this.running = false;
      }
    })();
    this.inFlight = work;
    await work;
    return total;
  }

  private async publishBatch(): Promise<number> {
    return prisma.$transaction(
      async (tx) => {
        const claimed = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM outbox_events
          WHERE published_at IS NULL AND available_at <= now()
          ORDER BY created_at
          LIMIT ${BATCH_SIZE}
          FOR UPDATE SKIP LOCKED`;
        if (claimed.length === 0) return 0;
        const events = await tx.outboxEvent.findMany({ where: { id: { in: claimed.map((c) => c.id) } }, orderBy: { createdAt: 'asc' } });

        for (const event of events) {
          if (event.eventType !== OUTBOX_ENQUEUE) {
            await tx.outboxEvent.update({ where: { id: event.id }, data: { publishedAt: new Date(), lastError: `unknown event type ${event.eventType}` } });
            continue;
          }
          const payload = event.payload as unknown as EnqueuePayload;
          const jobId = buildJobId(payload.taskId, payload.enqueueSequence);
          const message: QueueJobPayload = {
            taskId: payload.taskId,
            type: payload.type,
            enqueueSequence: payload.enqueueSequence,
            enqueuedAt: new Date().toISOString(),
          };
          try {
            await withTimeout(
              this.deps.queues[payload.queue].add(payload.type, message, jobOptions(jobId, payload.maxAttempts, this.deps.backoffBaseMs)),
              5000,
              'Redis publish timed out',
            );
            await tx.outboxEvent.update({ where: { id: event.id }, data: { publishedAt: new Date(), attempts: { increment: 1 }, lastError: null } });
            await tx.taskEvent.create({
              data: { taskId: payload.taskId, type: 'ENQUEUED', message: `Enqueued on ${payload.queue} as ${jobId}`, metadata: { jobId, queue: payload.queue } },
            });
            this.deps.metrics.outboxPublished.inc({ outcome: 'success' });
          } catch (err) {
            const delayMs = Math.min(60_000, 1000 * 2 ** Math.min(event.attempts, 6));
            await tx.outboxEvent.update({
              where: { id: event.id },
              data: { attempts: { increment: 1 }, availableAt: new Date(Date.now() + delayMs), lastError: (err as Error).message.slice(0, 1000) },
            });
            this.deps.metrics.outboxPublished.inc({ outcome: 'failure' });
            this.deps.logger.warn({ err, outboxId: event.id, taskId: payload.taskId, delayMs }, 'Outbox publish failed; will retry');
          }
        }
        return events.length;
      },
      { timeout: 60_000, maxWait: 10_000 },
    );
  }
}
