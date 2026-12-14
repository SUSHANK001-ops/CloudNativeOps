import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { INTERNAL_TOKEN_HEADER, buildJobId, type UserRole } from '@taskflow/shared-types';
import { createLogger, signAccessToken } from '@taskflow/shared-utils';
import { env } from '../src/config';
import { prisma } from '../src/db';
import { createApp } from '../src/app';
import { createTaskMetrics } from '../src/metrics';
import { createQueues, createRedis } from '../src/queue';
import { OutboxRelay } from '../src/outbox';

export const logger = createLogger({ service: 'task-test', level: 'silent' });
export const metrics = createTaskMetrics();
export const redis = createRedis(env.REDIS_URL);
export const queues = createQueues(redis);
export const relay = new OutboxRelay({ queues, logger, metrics, pollIntervalMs: 1_000_000, backoffBaseMs: 100 });
export const { app, ops } = createApp({ env, logger, metrics, redis, queues });

export function userToken(role: UserRole = 'USER', sub = randomUUID()) {
  const { token } = signAccessToken({ sub, email: `${sub}@example.test`, role }, env.JWT_ACCESS_SECRET, 900);
  return { sub, auth: `Bearer ${token}` };
}

export const compressionTask = (content = 'hello hello hello hello') => ({ type: 'DATA_COMPRESSION', name: 'compress', input: { content } });

export async function createTask(auth: string, body: object = compressionTask(), key?: string) {
  const req = request(app).post('/v1/tasks').set('Authorization', auth);
  if (key) req.set('Idempotency-Key', key);
  return req.send(body);
}

export const internal = (path: string, body: object) =>
  request(app).post(`/internal${path}`).set(INTERNAL_TOKEN_HEADER, env.INTERNAL_SERVICE_TOKEN).send(body);

export async function startAttempt(taskId: string, workerId = 'worker-a') {
  const task = await prisma.task.findUniqueOrThrow({ where: { id: taskId } });
  return internal(`/tasks/${taskId}/start`, { workerId, bullJobId: buildJobId(taskId, task.enqueueSequence), bullAttempt: 0 });
}

export async function resetState() {
  await prisma.outboxEvent.deleteMany();
  await prisma.taskResult.deleteMany();
  await prisma.taskEvent.deleteMany();
  await prisma.taskAttempt.deleteMany();
  await prisma.task.deleteMany();
  await redis.flushdb();
}
