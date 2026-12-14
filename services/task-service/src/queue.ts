import { Queue, type JobsOptions } from 'bullmq';
import { Redis, type RedisOptions } from 'ioredis';
import { QUEUE_NAMES, QUEUE_PREFIX, type QueueJobPayload, type QueueName } from '@taskflow/shared-types';

export function createRedis(url: string, overrides: RedisOptions = {}): Redis {
  return new Redis(url, { maxRetriesPerRequest: null, enableReadyCheck: true, ...overrides });
}

export type TaskQueues = Record<QueueName, Queue<QueueJobPayload>>;

export function createQueues(connection: Redis): TaskQueues {
  const entries = QUEUE_NAMES.map((name) => [name, new Queue<QueueJobPayload>(name, { connection, prefix: QUEUE_PREFIX })] as const);
  return Object.fromEntries(entries) as TaskQueues;
}

export function jobOptions(jobId: string, attempts: number, backoffBaseMs: number): JobsOptions {
  return {
    jobId,
    attempts,
    backoff: { type: 'exponential', delay: backoffBaseMs },
    // Redis keeps a bounded tail of finished jobs; PostgreSQL is the system of record.
    removeOnComplete: { age: 3600, count: 1000 },
    removeOnFail: { age: 24 * 3600, count: 5000 },
  };
}

export async function closeQueues(queues: TaskQueues): Promise<void> {
  await Promise.all(Object.values(queues).map((q) => q.close()));
}
