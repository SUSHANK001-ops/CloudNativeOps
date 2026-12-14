import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { buildJobId } from '@taskflow/shared-types';
import { prisma } from '../src/db';
import { app, compressionTask, createTask, internal, queues, redis, relay, resetState, startAttempt, userToken } from './helpers';

beforeEach(resetState);
afterAll(async () => {
  await Promise.all(Object.values(queues).map((q) => q.close()));
  await redis.quit();
  await prisma.$disconnect();
});

describe('task creation', () => {
  it('persists the task, an event and an outbox row in one transaction', async () => {
    const alice = userToken();
    const res = await createTask(alice.auth);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ type: 'DATA_COMPRESSION', status: 'PENDING', queue: 'standard', userId: alice.sub, attemptCount: 0 });
    expect(res.headers.location).toBe(`/api/v1/tasks/${res.body.id}`);

    const outbox = await prisma.outboxEvent.findMany({ where: { aggregateId: res.body.id } });
    expect(outbox).toHaveLength(1);
    expect(outbox[0]!.publishedAt).toBeNull();
    const events = await prisma.taskEvent.findMany({ where: { taskId: res.body.id } });
    expect(events.map((e) => e.type)).toEqual(['CREATED']);
  });

  it('publishes outbox rows to BullMQ with a deterministic job ID, exactly once', async () => {
    const alice = userToken();
    const res = await createTask(alice.auth);
    expect(await relay.runOnce()).toBe(1);
    expect(await relay.runOnce()).toBe(0);

    const job = await queues.standard.getJob(buildJobId(res.body.id, 1));
    expect(job?.data).toMatchObject({ taskId: res.body.id, type: 'DATA_COMPRESSION', enqueueSequence: 1 });
    expect(job?.opts.attempts).toBe(3);
    expect(await queues.standard.getJobCountByTypes('waiting')).toBe(1);

    // Simulate a crash after publish but before the row was marked: re-publishing is a no-op.
    await prisma.outboxEvent.updateMany({ data: { publishedAt: null } });
    await relay.runOnce();
    expect(await queues.standard.getJobCountByTypes('waiting')).toBe(1);
    const events = await prisma.taskEvent.findMany({ where: { taskId: res.body.id, type: 'ENQUEUED' } });
    expect(events.length).toBeGreaterThanOrEqual(1);
  });

  it('routes compute-heavy task types to the compute queue', async () => {
    const res = await createTask(userToken().auth, { type: 'CPU_BENCHMARK', input: { algorithm: 'prime-sieve', size: 10_000 } });
    expect(res.status).toBe(201);
    expect(res.body.queue).toBe('compute');
  });

  it('rejects invalid input with field-level details', async () => {
    const alice = userToken();
    const res = await createTask(alice.auth, { type: 'CPU_BENCHMARK', input: { algorithm: 'matrix-multiply', size: 5000 } });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
    expect(JSON.stringify(res.body.error.details)).toContain('size');

    const unknownType = await createTask(alice.auth, { type: 'SHELL_COMMAND', input: { cmd: 'rm -rf /' } });
    expect(unknownType.status).toBe(400);
    expect(await prisma.task.count()).toBe(0);
  });

  it('rejects oversized request bodies', async () => {
    const res = await createTask(userToken().auth, compressionTask('x'.repeat(3_500_000)));
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('requires authentication', async () => {
    const res = await request(app).post('/v1/tasks').send(compressionTask());
    expect(res.status).toBe(401);
  });
});

describe('idempotent submission', () => {
  it('returns the original task when the same key and body are replayed', async () => {
    const alice = userToken();
    const first = await createTask(alice.auth, compressionTask(), 'order-42');
    const second = await createTask(alice.auth, compressionTask(), 'order-42');
    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.body.id).toBe(first.body.id);
    expect(await prisma.task.count()).toBe(1);
  });

  it('rejects reuse of a key with a different body', async () => {
    const alice = userToken();
    await createTask(alice.auth, compressionTask('a'), 'order-43');
    const res = await createTask(alice.auth, compressionTask('b'), 'order-43');
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('creates a single task under concurrent submissions with the same key', async () => {
    const alice = userToken();
    const results = await Promise.all(Array.from({ length: 8 }, () => createTask(alice.auth, compressionTask(), 'burst-1')));
    expect(new Set(results.map((r) => r.body.id)).size).toBe(1);
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(await prisma.task.count()).toBe(1);
  });

  it('scopes keys per user', async () => {
    const a = await createTask(userToken().auth, compressionTask(), 'shared-key');
    const b = await createTask(userToken().auth, compressionTask(), 'shared-key');
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    expect(a.body.id).not.toBe(b.body.id);
  });
});

describe('ownership and retrieval', () => {
  it('hides other users tasks behind 404 on every task route', async () => {
    const alice = userToken();
    const mallory = userToken();
    const { body } = await createTask(alice.auth);
    for (const path of ['', '/attempts', '/events', '/result', '/result/download']) {
      const res = await request(app).get(`/v1/tasks/${body.id}${path}`).set('Authorization', mallory.auth);
      expect(res.status, path).toBe(404);
    }
    for (const action of ['cancel', 'retry']) {
      const res = await request(app).post(`/v1/tasks/${body.id}/${action}`).set('Authorization', mallory.auth);
      expect(res.status, action).toBe(404);
    }
    const list = await request(app).get('/v1/tasks').set('Authorization', mallory.auth);
    expect(list.body.pagination.total).toBe(0);
  });

  it('allows administrators to read any task and list across users', async () => {
    const alice = userToken();
    const admin = userToken('ADMIN');
    const { body } = await createTask(alice.auth);
    expect((await request(app).get(`/v1/tasks/${body.id}`).set('Authorization', admin.auth)).status).toBe(200);
    const all = await request(app).get('/v1/tasks?scope=all').set('Authorization', admin.auth);
    expect(all.body.pagination.total).toBe(1);
    const denied = await request(app).get('/v1/tasks?scope=all').set('Authorization', alice.auth);
    expect(denied.status).toBe(403);
  });

  it('filters, searches, sorts and paginates', async () => {
    const alice = userToken();
    await createTask(alice.auth, { type: 'DATA_COMPRESSION', name: 'nightly export', input: { content: 'abc' } });
    await createTask(alice.auth, { type: 'CPU_BENCHMARK', name: 'bench', input: { algorithm: 'sha256-chain', size: 1000 } });
    const third = await createTask(alice.auth, { type: 'DATA_COMPRESSION', name: 'weekly export', input: { content: 'def' } });

    const byType = await request(app).get('/v1/tasks?type=CPU_BENCHMARK').set('Authorization', alice.auth);
    expect(byType.body.data).toHaveLength(1);
    const search = await request(app).get('/v1/tasks?q=EXPORT').set('Authorization', alice.auth);
    expect(search.body.data).toHaveLength(2);
    const byId = await request(app).get(`/v1/tasks?q=${third.body.id}`).set('Authorization', alice.auth);
    expect(byId.body.data[0].id).toBe(third.body.id);
    const page = await request(app).get('/v1/tasks?pageSize=2&page=2&sortBy=createdAt&sortOrder=asc').set('Authorization', alice.auth);
    expect(page.body.pagination).toMatchObject({ total: 3, totalPages: 2, page: 2 });
    expect(page.body.data[0].id).toBe(third.body.id);
    const status = await request(app).get('/v1/tasks?status=PENDING,FAILED').set('Authorization', alice.auth);
    expect(status.body.data).toHaveLength(3);
  });

  it('rejects malformed IDs', async () => {
    const res = await request(app).get('/v1/tasks/not-a-uuid').set('Authorization', userToken().auth);
    expect(res.status).toBe(400);
  });
});

describe('cancellation', () => {
  it('cancels a pending task, removes its job and refuses a second cancel', async () => {
    const alice = userToken();
    const { body } = await createTask(alice.auth);
    await relay.runOnce();
    const res = await request(app).post(`/v1/tasks/${body.id}/cancel`).set('Authorization', alice.auth);
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('CANCELLED');
    expect(await queues.standard.getJob(buildJobId(body.id, 1))).toBeUndefined();

    const again = await request(app).post(`/v1/tasks/${body.id}/cancel`).set('Authorization', alice.auth);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('INVALID_TRANSITION');
  });

  it('makes a worker skip a job whose task was cancelled', async () => {
    const alice = userToken();
    const { body } = await createTask(alice.auth);
    await request(app).post(`/v1/tasks/${body.id}/cancel`).set('Authorization', alice.auth);
    const start = await startAttempt(body.id);
    expect(start.body).toEqual({ proceed: false, reason: 'task_cancelled' });
  });

  it('cannot cancel a processing task', async () => {
    const alice = userToken();
    const { body } = await createTask(alice.auth);
    await startAttempt(body.id);
    const res = await request(app).post(`/v1/tasks/${body.id}/cancel`).set('Authorization', alice.auth);
    expect(res.status).toBe(409);
  });
});

describe('worker lifecycle API', () => {
  it('requires the internal service token', async () => {
    const { body } = await createTask(userToken().auth);
    const res = await request(app).post(`/internal/tasks/${body.id}/start`).send({ workerId: 'x', bullJobId: 'y', bullAttempt: 0 });
    expect(res.status).toBe(401);
    const forged = await request(app).post(`/internal/tasks/${body.id}/start`).set('x-internal-token', 'wrong').send({});
    expect(forged.status).toBe(401);
  });

  it('runs PENDING -> PROCESSING -> COMPLETED and stores one result', async () => {
    const alice = userToken();
    const { body } = await createTask(alice.auth);
    const start = await startAttempt(body.id);
    expect(start.body).toMatchObject({ proceed: true, attemptNumber: 1, type: 'DATA_COMPRESSION', input: { content: 'hello hello hello hello' } });
    const attemptId = start.body.attemptId as string;

    expect((await internal(`/tasks/${body.id}/progress`, { attemptId, progress: 40, message: 'Compressing' })).status).toBe(204);
    const mid = await request(app).get(`/v1/tasks/${body.id}`).set('Authorization', alice.auth);
    expect(mid.body).toMatchObject({ status: 'PROCESSING', progress: 40, progressMessage: 'Compressing', workerId: 'worker-a' });

    const artifact = { base64: Buffer.from('gzip-bytes').toString('base64'), contentType: 'application/gzip', fileName: 'out.txt.gz' };
    const done = await internal(`/tasks/${body.id}/complete`, { attemptId, durationMs: 12, summary: { originalBytes: 23 }, artifact });
    expect(done.status).toBe(204);
    // A retried HTTP call with the same attempt is accepted without a second write.
    expect((await internal(`/tasks/${body.id}/complete`, { attemptId, durationMs: 12, summary: {}, artifact })).status).toBe(204);

    const task = await request(app).get(`/v1/tasks/${body.id}`).set('Authorization', alice.auth);
    expect(task.body).toMatchObject({ status: 'COMPLETED', progress: 100, durationMs: 12, hasResult: true });
    const result = await request(app).get(`/v1/tasks/${body.id}/result`).set('Authorization', alice.auth);
    expect(result.body.summary).toEqual({ originalBytes: 23 });
    expect(result.body.artifact).toMatchObject({ contentType: 'application/gzip', sizeBytes: 10 });

    const download = await request(app).get(`/v1/tasks/${body.id}/result/download`).set('Authorization', alice.auth).buffer(true);
    expect(download.status).toBe(200);
    expect(download.headers['content-type']).toBe('application/gzip');
    expect(download.headers['content-disposition']).toBe('attachment; filename="out.txt.gz"');
    expect(download.headers['x-content-type-options']).toBe('nosniff');

    // Redelivery after completion does no work.
    expect((await startAttempt(body.id)).body).toEqual({ proceed: false, reason: 'task_completed' });
    const events = await request(app).get(`/v1/tasks/${body.id}/events`).set('Authorization', alice.auth);
    expect(events.body.data.map((e: { type: string }) => e.type)).toEqual(['CREATED', 'STARTED', 'COMPLETED']);
  });

  it('closes the abandoned attempt when a stalled job is reclaimed and rejects the stale worker', async () => {
    const { body } = await createTask(userToken().auth);
    const first = await startAttempt(body.id, 'worker-a');
    const second = await startAttempt(body.id, 'worker-b');
    expect(second.body.attemptNumber).toBe(2);

    const attempts = await prisma.taskAttempt.findMany({ where: { taskId: body.id }, orderBy: { attemptNumber: 'asc' } });
    expect(attempts.map((a) => a.status)).toEqual(['ABANDONED', 'RUNNING']);

    const stale = await internal(`/tasks/${body.id}/complete`, { attemptId: first.body.attemptId, durationMs: 5, summary: { from: 'a' } });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('STALE_ATTEMPT');
    expect((await internal(`/tasks/${body.id}/progress`, { attemptId: first.body.attemptId, progress: 50 })).status).toBe(409);

    await internal(`/tasks/${body.id}/complete`, { attemptId: second.body.attemptId, durationMs: 5, summary: { from: 'b' } });
    const result = await prisma.taskResult.findUniqueOrThrow({ where: { taskId: body.id } });
    expect(result.summary).toEqual({ from: 'b' });
  });

  it('schedules automatic retries, then fails permanently, then allows a manual retry', async () => {
    const alice = userToken();
    const { body } = await createTask(alice.auth);

    const a1 = await startAttempt(body.id);
    const r1 = await internal(`/tasks/${body.id}/fail`, {
      attemptId: a1.body.attemptId, durationMs: 3, errorCode: 'INJECTED_FAULT', errorMessage: 'boom', retryable: true, willRetry: true, nextRetryDelayMs: 2000,
    });
    expect(r1.body.status).toBe('PENDING');

    const a2 = await startAttempt(body.id);
    expect(a2.body.attemptNumber).toBe(2);
    const r2 = await internal(`/tasks/${body.id}/fail`, {
      attemptId: a2.body.attemptId, durationMs: 3, errorCode: 'INJECTED_FAULT', errorMessage: 'boom again', retryable: true, willRetry: false,
    });
    expect(r2.body.status).toBe('FAILED');
    // Duplicate fail report is ignored.
    const dup = await internal(`/tasks/${body.id}/fail`, {
      attemptId: a2.body.attemptId, durationMs: 3, errorCode: 'INJECTED_FAULT', errorMessage: 'boom again', retryable: true, willRetry: false,
    });
    expect(dup.status).toBe(200);

    const failed = await request(app).get(`/v1/tasks/${body.id}`).set('Authorization', alice.auth);
    expect(failed.body).toMatchObject({ status: 'FAILED', attemptCount: 2, errorCode: 'INJECTED_FAULT', errorMessage: 'boom again' });

    const retry = await request(app).post(`/v1/tasks/${body.id}/retry`).set('Authorization', alice.auth);
    expect(retry.status).toBe(202);
    expect(retry.body).toMatchObject({ status: 'PENDING', errorCode: null, progress: 0 });
    const task = await prisma.task.findUniqueOrThrow({ where: { id: body.id } });
    expect(task.enqueueSequence).toBe(2);

    // The job from the first enqueue sequence is now superseded.
    const old = await internal(`/tasks/${body.id}/start`, { workerId: 'w', bullJobId: buildJobId(body.id, 1), bullAttempt: 0 });
    expect(old.body).toEqual({ proceed: false, reason: 'superseded_job' });

    await relay.runOnce();
    expect(await queues.standard.getJob(buildJobId(body.id, 2))).toBeDefined();
    const a3 = await startAttempt(body.id);
    expect(a3.body.attemptNumber).toBe(3);

    const retryAgain = await request(app).post(`/v1/tasks/${body.id}/retry`).set('Authorization', alice.auth);
    expect(retryAgain.status).toBe(409);

    const attempts = await request(app).get(`/v1/tasks/${body.id}/attempts`).set('Authorization', alice.auth);
    expect(attempts.body.data.map((a: { status: string }) => a.status)).toEqual(['FAILED', 'FAILED', 'RUNNING']);
  });

  it('refuses a result for a task that is not processing', async () => {
    const { body } = await createTask(userToken().auth);
    const res = await internal(`/tasks/${body.id}/complete`, { attemptId: '00000000-0000-4000-8000-000000000000', durationMs: 1, summary: {} });
    expect(res.status).toBe(409);
  });
});

describe('fault injection guard', () => {
  it('accepts failFirstAttempts when fault injection is enabled', async () => {
    const res = await createTask(userToken().auth, { type: 'CPU_BENCHMARK', input: { algorithm: 'prime-sieve', size: 1000, failFirstAttempts: 1 } });
    expect(res.status).toBe(201);
  });
});
