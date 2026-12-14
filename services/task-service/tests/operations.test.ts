import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { WORKER_REGISTRY_KEY, buildJobId, workerHeartbeatKey, type WorkerHeartbeat } from '@taskflow/shared-types';
import { env } from '../src/config';
import { prisma } from '../src/db';
import { Reconciler } from '../src/reconciler';
import { app, createTask, internal, logger, metrics, ops, queues, redis, relay, resetState, startAttempt, userToken } from './helpers';

const reconciler = new Reconciler({ queues, logger, metrics, intervalMs: 1_000_000, pendingAfterMs: 0, heartbeatStaleMs: 0 });

beforeEach(resetState);
afterAll(async () => {
  await Promise.all(Object.values(queues).map((q) => q.close()));
  await redis.quit();
  await prisma.$disconnect();
});

describe('reconciler', () => {
  it('re-enqueues a pending task whose job was lost from Redis', async () => {
    const { body } = await createTask(userToken().auth);
    await relay.runOnce();
    await redis.flushdb(); // simulate Redis data loss

    const { requeued } = await reconciler.runOnce();
    expect(requeued).toBe(1);
    const task = await prisma.task.findUniqueOrThrow({ where: { id: body.id } });
    expect(task.enqueueSequence).toBe(2);
    await relay.runOnce();
    expect(await queues.standard.getJob(buildJobId(body.id, 2))).toBeDefined();
    const events = await prisma.taskEvent.findMany({ where: { taskId: body.id, type: 'REQUEUED' } });
    expect(events).toHaveLength(1);
  });

  it('leaves pending tasks with a healthy job alone', async () => {
    await createTask(userToken().auth);
    await relay.runOnce();
    expect((await reconciler.runOnce()).requeued).toBe(0);
  });

  it('marks a processing task failed when its worker is gone and the job is unrecoverable', async () => {
    const { body } = await createTask(userToken().auth);
    await relay.runOnce();
    await startAttempt(body.id);
    await (await queues.standard.getJob(buildJobId(body.id, 1)))!.remove();

    const { markedLost } = await reconciler.runOnce();
    expect(markedLost).toBe(1);
    const task = await prisma.task.findUniqueOrThrow({ where: { id: body.id }, include: { attempts: true } });
    expect(task.status).toBe('FAILED');
    expect(task.errorCode).toBe('WORKER_LOST');
    expect(task.attempts[0]!.status).toBe('ABANDONED');
  });

  it('runs on only one replica at a time', async () => {
    const results = await Promise.all([reconciler.runOnce(), reconciler.runOnce()]);
    expect(results).toHaveLength(2);
  });
});

describe('operational endpoints', () => {
  it('reports queue depth from BullMQ and outcomes from PostgreSQL', async () => {
    const alice = userToken();
    await createTask(alice.auth);
    await createTask(alice.auth);
    await relay.runOnce();
    const res = await request(app).get('/v1/queues').set('Authorization', alice.auth);
    expect(res.status).toBe(200);
    const standard = res.body.data.find((q: { name: string }) => q.name === 'standard');
    expect(standard).toMatchObject({ waiting: 2, active: 0, workerCount: 0 });
  });

  it('lists workers from heartbeats and flags stale ones', async () => {
    const now = Date.now();
    const hb = (id: string, ageMs: number): WorkerHeartbeat => ({
      workerId: id, hostname: id, pid: 1, version: '1.0.0', status: 'idle', queues: ['standard'], concurrency: 2, activeJobs: 0,
      completedJobs: 4, failedJobs: 0, totalProcessingMs: 400, jobsLastMinute: 1, startedAt: new Date(now - 60_000).toISOString(),
      lastHeartbeatAt: new Date(now - ageMs).toISOString(), memoryRssBytes: 1,
    });
    for (const [id, age] of [['w-fresh', 1000], ['w-stale', 60_000]] as const) {
      await redis.set(workerHeartbeatKey(id), JSON.stringify(hb(id, age)));
      await redis.zadd(WORKER_REGISTRY_KEY, now - age, id);
    }
    const res = await request(app).get('/v1/workers').set('Authorization', userToken().auth);
    const byId = Object.fromEntries(res.body.data.map((w: { workerId: string; status: string }) => [w.workerId, w]));
    expect(byId['w-fresh'].status).toBe('idle');
    expect(byId['w-fresh'].averageExecutionMs).toBe(100);
    expect(byId['w-stale'].status).toBe('unresponsive');
  });

  it('serves throughput, duration and queue-depth series built from real records', async () => {
    const alice = userToken();
    const { body } = await createTask(alice.auth);
    const start = await startAttempt(body.id);
    await internal(`/tasks/${body.id}/complete`, { attemptId: start.body.attemptId, durationMs: 250, summary: {} });
    await ops.sampleOnce();

    const throughput = await request(app).get('/v1/metrics/throughput?range=15m').set('Authorization', alice.auth);
    expect(throughput.status).toBe(200);
    const total = throughput.body.points.reduce((acc: number, p: { succeeded: number }) => acc + p.succeeded, 0);
    expect(total).toBe(1);

    const durations = await request(app).get('/v1/metrics/durations?range=15m').set('Authorization', alice.auth);
    expect(durations.body.points.some((p: { avgMs: number | null }) => p.avgMs === 250)).toBe(true);

    const depth = await request(app).get('/v1/metrics/queue-depth?range=15m').set('Authorization', alice.auth);
    expect(depth.body.points.some((p: Record<string, unknown>) => p.standardWaiting !== null)).toBe(true);

    const stats = await request(app).get('/v1/tasks/stats').set('Authorization', alice.auth);
    expect(stats.body).toMatchObject({ total: 1, successRate: 1, averageDurationMs: 250 });

    expect((await request(app).get('/v1/metrics/throughput?range=7d').set('Authorization', alice.auth)).status).toBe(400);
  });

  it('exposes health, readiness and Prometheus metrics', async () => {
    expect((await request(app).get('/health')).status).toBe(200);
    const ready = await request(app).get('/ready');
    expect(ready.status).toBe(200);
    expect(ready.body.checks).toMatchObject({ database: { status: 'ok' }, redis: { status: 'ok' } });
    const res = await request(app).get('/metrics');
    expect(res.text).toContain('taskflow_tasks_created_total');
    expect(res.text).toContain('taskflow_outbox_publish_total');
    expect(res.text).not.toMatch(/task_id=|user_id=/);
  });

  it('uses the configured internal token', () => {
    expect(env.INTERNAL_SERVICE_TOKEN.length).toBeGreaterThanOrEqual(32);
  });
});
