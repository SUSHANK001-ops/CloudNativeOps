import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { QUEUE_PREFIX, WORKER_REGISTRY_KEY, buildJobId, workerHeartbeatKey, type QueueJobPayload, type TaskType, type WorkerHeartbeat } from '@taskflow/shared-types';
import { createLogger } from '@taskflow/shared-utils';
import { WorkerRuntime, type RuntimeOptions } from '../src/runtime';
import { TaskServiceClient } from '../src/task-client';
import { createWorkerMetrics } from '../src/metrics';
import type { Processor } from '../src/processors';
import { startFakeTaskService, type FakeTask } from './fake-task-service';

const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:56380/2';
const TOKEN = 'test-only-internal-token-0123456789abcdefghij';
const logger = createLogger({ service: 'worker-test', level: 'silent' });

let fake: Awaited<ReturnType<typeof startFakeTaskService>>;
let admin: Redis;
let queue: Queue<QueueJobPayload>;
const runtimes: WorkerRuntime[] = [];
const connections: Redis[] = [];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(predicate: () => boolean | Promise<boolean>, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await sleep(50);
  }
  throw new Error('condition not met in time');
}

function makeRuntime(workerId: string, overrides: Partial<RuntimeOptions> = {}, processors?: Partial<Record<TaskType, Processor>>) {
  const createConnection = () => {
    const c = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
    connections.push(c);
    return c;
  };
  const runtime = new WorkerRuntime({
    options: {
      workerId, version: 'test', queues: ['standard'], concurrency: 2, lockDurationMs: 30_000, stalledIntervalMs: 30_000,
      maxStalledCount: 2, heartbeatIntervalMs: 200, progressThrottleMs: 0, ...overrides,
    },
    createConnection,
    redis: createConnection(),
    client: new TaskServiceClient(fake.url, TOKEN, { retries: 1, timeoutMs: 5000 }),
    logger,
    metrics: createWorkerMetrics(),
    processors,
  });
  runtimes.push(runtime);
  return runtime;
}

async function enqueue(task: FakeTask, attempts = 3, backoffMs = 50) {
  await queue.add(task.type, { taskId: task.id, type: task.type, enqueueSequence: task.enqueueSequence, enqueuedAt: new Date().toISOString() }, {
    jobId: buildJobId(task.id, task.enqueueSequence), attempts, backoff: { type: 'exponential', delay: backoffMs },
  });
}

beforeAll(async () => {
  fake = await startFakeTaskService(TOKEN);
  admin = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
  queue = new Queue('standard', { connection: admin, prefix: QUEUE_PREFIX });
});
beforeEach(async () => {
  await admin.flushdb();
  fake.tasks.clear();
});
afterEach(async () => {
  await Promise.all(runtimes.splice(0).map((r) => r.stop(2000)));
});
afterAll(async () => {
  await queue.close();
  await Promise.all([...connections, admin].map((c) => c.quit().catch(() => undefined)));
  await fake.close();
});

describe('worker runtime', () => {
  it('executes a real job, reports progress and stores the result', async () => {
    await makeRuntime('w1').start();
    const task = fake.add('DATA_COMPRESSION', { content: 'abc '.repeat(500) });
    await enqueue(task);
    await waitFor(() => task.status === 'COMPLETED');
    expect(task.results[0]).toMatchObject({ kind: 'compression-report', originalBytes: 2000, roundTripVerified: true });
    expect(task.progress.length).toBeGreaterThan(0);
    expect(task.workers).toEqual(['w1']);
  });

  it('fails permanently without retrying when the input is invalid', async () => {
    await makeRuntime('w1').start();
    const task = fake.add('CSV_PROCESSING', { csv: 'a,a\n1,2' });
    await enqueue(task);
    await waitFor(() => task.status === 'FAILED');
    expect(task.attemptCount).toBe(1);
    expect(task.failures).toEqual([{ errorCode: 'MALFORMED_CSV', willRetry: false }]);
    await waitFor(async () => (await queue.getJobCountByTypes('failed')) === 1);
  });

  it('retries transient failures with exponential backoff, then succeeds', async () => {
    await makeRuntime('w1').start();
    const task = fake.add('CPU_BENCHMARK', { algorithm: 'prime-sieve', size: 1000, failFirstAttempts: 2 });
    await enqueue(task, 3, 50);
    await waitFor(() => task.status === 'COMPLETED');
    expect(task.attemptCount).toBe(3);
    expect(task.failures.map((f) => [f.errorCode, f.willRetry, f.nextRetryDelayMs])).toEqual([
      ['INJECTED_FAULT', true, 50],
      ['INJECTED_FAULT', true, 100],
    ]);
  });

  it('marks the task failed once retries are exhausted', async () => {
    await makeRuntime('w1').start();
    const task = fake.add('CPU_BENCHMARK', { algorithm: 'prime-sieve', size: 1000, failFirstAttempts: 5 });
    await enqueue(task, 2, 20);
    await waitFor(() => task.status === 'FAILED');
    expect(task.failures.map((f) => f.willRetry)).toEqual([true, false]);
  });

  it('shares one queue across several workers with each job processed exactly once', async () => {
    await Promise.all(['w1', 'w2', 'w3'].map((id) => makeRuntime(id).start()));
    const tasks = Array.from({ length: 24 }, (_, i) => fake.add('CPU_BENCHMARK', { algorithm: 'sha256-chain', size: 20_000 + i }));
    await Promise.all(tasks.map((t) => enqueue(t)));
    await waitFor(() => tasks.every((t) => t.status === 'COMPLETED'), 30_000);
    expect(tasks.every((t) => t.attemptCount === 1 && t.results.length === 1)).toBe(true);
    const used = new Set(tasks.flatMap((t) => t.workers));
    expect(used.size).toBeGreaterThan(1);
  });

  it('skips a duplicate delivery for a task that is already complete', async () => {
    await makeRuntime('w1').start();
    const task = fake.add('DATA_COMPRESSION', { content: 'x' });
    task.status = 'COMPLETED';
    await enqueue(task);
    await waitFor(async () => (await queue.getJobCountByTypes('completed')) === 1);
    expect(task.attemptCount).toBe(0);
  });

  it('publishes heartbeats with live counters', async () => {
    const runtime = makeRuntime('w-hb');
    await runtime.start();
    const task = fake.add('DATA_COMPRESSION', { content: 'hello' });
    await enqueue(task);
    await waitFor(() => task.status === 'COMPLETED');
    await waitFor(async () => {
      const raw = await admin.get(workerHeartbeatKey('w-hb'));
      return raw !== null && (JSON.parse(raw) as WorkerHeartbeat).completedJobs === 1;
    });
    expect(await admin.zscore(WORKER_REGISTRY_KEY, 'w-hb')).not.toBeNull();
  });

  it('drains in-flight jobs on graceful shutdown before stopping', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const runtime = makeRuntime('w-drain', {}, {
      DATA_COMPRESSION: async (_input, ctx) => {
        ctx.progress(10, 'waiting on gate');
        await gate;
        return { summary: { drained: true } };
      },
    });
    await runtime.start();
    const task = fake.add('DATA_COMPRESSION', { content: 'x' });
    await enqueue(task);
    await waitFor(() => task.status === 'PROCESSING');

    const stopping = runtime.stop(10_000);
    await sleep(200);
    expect(runtime.snapshot().status).toBe('draining');
    expect(task.status).toBe('PROCESSING');
    release();
    expect(await stopping).toEqual({ forced: false });
    expect(task.status).toBe('COMPLETED');
    const hb = JSON.parse((await admin.get(workerHeartbeatKey('w-drain')))!) as WorkerHeartbeat;
    expect(hb.status).toBe('stopped');
  });

  it('recovers a job after its worker dies mid-execution', async () => {
    const fastStall = { lockDurationMs: 1500, stalledIntervalMs: 1000 };
    const crashed = makeRuntime('w-crash', fastStall, {
      DATA_COMPRESSION: () => new Promise(() => undefined), // never finishes
    });
    await crashed.start();
    const task = fake.add('DATA_COMPRESSION', { content: 'recover me' });
    await enqueue(task);
    await waitFor(() => task.status === 'PROCESSING');

    // Simulate a hard crash: drop the Redis connections so the lock is never renewed.
    for (const c of connections) if (c !== admin) c.disconnect(false);
    runtimes.splice(runtimes.indexOf(crashed), 1);

    await makeRuntime('w-rescue', fastStall).start();
    await waitFor(() => task.status === 'COMPLETED', 20_000);
    expect(task.workers).toEqual(['w-crash', 'w-rescue']);
    expect(task.attemptCount).toBe(2);
    expect(task.results).toHaveLength(1);
  });
});
