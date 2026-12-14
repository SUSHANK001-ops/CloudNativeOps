import express, { type Router } from 'express';
import { z } from 'zod';
import { ERROR_CODES, LIMITS, listTasksQuerySchema, type Paginated, type TaskSummaryDto } from '@taskflow/shared-types';
import { AppError, validationError } from '@taskflow/shared-utils';
import { prisma } from './db';
import { authenticate, requireInternalToken } from './auth';
import { toAttempt, toEvent, toResult, toTaskDetail, toTaskSummary } from './dto';
import type { TasksService } from './tasks.service';
import type { LifecycleService } from './lifecycle.service';
import { rangeKeys, type OperationsService } from './operations';
import type { Env } from './config';

function parse<T extends z.ZodTypeAny>(schema: T, value: unknown): z.infer<T> {
  const result = schema.safeParse(value);
  if (!result.success) throw validationError(result.error);
  return result.data;
}

const idSchema = z.string().uuid('Task ID must be a UUID');
const idempotencyKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(LIMITS.idempotencyKeyMaxLength)
  .regex(/^[A-Za-z0-9._:-]+$/, 'Idempotency-Key may contain letters, digits and . _ : - only');
const rangeSchema = z.object({ range: z.enum(rangeKeys as [string, ...string[]]).default('1h') });
const scopeSchema = z.object({ scope: z.enum(['mine', 'all']).default('mine') });

/** Characters allowed in the download file name; everything else is replaced. */
const safeFileName = (name: string) => name.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120) || 'result.bin';

export function createPublicRoutes(deps: { env: Env; tasks: TasksService; ops: OperationsService }): Router {
  const { tasks, ops } = deps;
  const router = express.Router();
  router.use(['/v1/tasks', '/v1/queues', '/v1/workers', '/v1/metrics'], authenticate(deps.env.JWT_ACCESS_SECRET));

  // ---------------------------------------------------------------- tasks
  router.post('/v1/tasks', async (req, res) => {
    const rawKey = req.header('idempotency-key');
    const key = rawKey === undefined ? undefined : parse(idempotencyKeySchema, rawKey);
    const { task, replayed } = await tasks.create(req.auth!, req.body, key);
    res.setHeader('Location', `/api/v1/tasks/${task.id}`);
    if (replayed) res.setHeader('Idempotent-Replayed', 'true');
    res.status(replayed ? 200 : 201).json(toTaskDetail(task));
  });

  router.get('/v1/tasks', async (req, res) => {
    const query = parse(listTasksQuerySchema, req.query);
    const { tasks: rows, pagination } = await tasks.list(req.auth!, query);
    const body: Paginated<TaskSummaryDto> = { data: rows.map(toTaskSummary), pagination };
    res.json(body);
  });

  router.get('/v1/tasks/stats', async (req, res) => {
    const { scope } = parse(scopeSchema, req.query);
    res.json(await tasks.stats(req.auth!, scope));
  });

  router.get('/v1/tasks/events/recent', async (req, res) => {
    const { scope, limit } = parse(scopeSchema.extend({ limit: z.coerce.number().int().min(1).max(100).default(20) }), req.query);
    if (scope === 'all' && req.auth!.role !== 'ADMIN') throw AppError.forbidden('Only administrators can view all events');
    const events = await ops.recentEvents(scope === 'all' ? null : req.auth!.sub, limit);
    res.json({ data: events.map((e) => ({ ...toEvent(e), taskType: e.task.type, taskName: e.task.name })) });
  });

  router.get('/v1/tasks/:id', async (req, res) => {
    const task = await tasks.getOwned(req.auth!, parse(idSchema, req.params.id), { result: { select: { id: true } } });
    res.json(toTaskDetail(task));
  });

  router.get('/v1/tasks/:id/attempts', async (req, res) => {
    const task = await tasks.getOwned(req.auth!, parse(idSchema, req.params.id));
    const attempts = await prisma.taskAttempt.findMany({ where: { taskId: task.id }, orderBy: { attemptNumber: 'asc' } });
    res.json({ data: attempts.map(toAttempt) });
  });

  router.get('/v1/tasks/:id/events', async (req, res) => {
    const task = await tasks.getOwned(req.auth!, parse(idSchema, req.params.id));
    const events = await prisma.taskEvent.findMany({ where: { taskId: task.id }, orderBy: { createdAt: 'asc' } });
    res.json({ data: events.map(toEvent) });
  });

  router.get('/v1/tasks/:id/result', async (req, res) => {
    const task = await tasks.getOwned(req.auth!, parse(idSchema, req.params.id));
    const result = await prisma.taskResult.findUnique({ where: { taskId: task.id }, omit: { artifact: true } });
    if (!result) throw new AppError(404, ERROR_CODES.RESULT_NOT_AVAILABLE, `No result is available; task is ${task.status}`);
    res.json(toResult(result));
  });

  router.get('/v1/tasks/:id/result/download', async (req, res) => {
    const task = await tasks.getOwned(req.auth!, parse(idSchema, req.params.id));
    const result = await prisma.taskResult.findUnique({ where: { taskId: task.id } });
    if (!result) throw new AppError(404, ERROR_CODES.RESULT_NOT_AVAILABLE, `No result is available; task is ${task.status}`);

    const allowed = new Set(['application/pdf', 'application/gzip', 'application/json']);
    let body: Buffer;
    let contentType: string;
    let fileName: string;
    if (result.artifact && result.artifactContentType && allowed.has(result.artifactContentType)) {
      body = Buffer.from(result.artifact);
      contentType = result.artifactContentType;
      fileName = safeFileName(result.artifactFileName ?? `${task.id}.bin`);
    } else {
      body = Buffer.from(JSON.stringify(result.summary, null, 2));
      contentType = 'application/json';
      fileName = `${task.type.toLowerCase()}-${task.id}.json`;
    }
    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Length', String(body.length));
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    if (result.artifactSha256) res.setHeader('Digest', `sha-256=${Buffer.from(result.artifactSha256, 'hex').toString('base64')}`);
    res.end(body);
  });

  router.post('/v1/tasks/:id/cancel', async (req, res) => {
    const task = await tasks.cancel(req.auth!, parse(idSchema, req.params.id));
    res.json(toTaskDetail(task));
  });

  router.post('/v1/tasks/:id/retry', async (req, res) => {
    const task = await tasks.retry(req.auth!, parse(idSchema, req.params.id));
    res.status(202).json(toTaskDetail(task));
  });

  // ----------------------------------------------------------- operations
  router.get('/v1/queues', async (_req, res) => {
    res.json({ data: await ops.queues() });
  });

  router.get('/v1/workers', async (_req, res) => {
    res.json({ data: await ops.workers() });
  });

  router.get('/v1/metrics/throughput', async (req, res) => {
    res.json(await ops.throughput(parse(rangeSchema, req.query).range as never));
  });
  router.get('/v1/metrics/durations', async (req, res) => {
    res.json(await ops.durations(parse(rangeSchema, req.query).range as never));
  });
  router.get('/v1/metrics/durations-by-type', async (req, res) => {
    res.json(await ops.durationsByType(parse(rangeSchema, req.query).range as never));
  });
  router.get('/v1/metrics/queue-depth', async (req, res) => {
    res.json(await ops.queueDepth(parse(rangeSchema, req.query).range as never));
  });
  router.get('/v1/metrics/worker-activity', async (req, res) => {
    res.json(await ops.workerActivity(parse(rangeSchema, req.query).range as never));
  });

  return router;
}

const startSchema = z.object({ workerId: z.string().min(1).max(128), bullJobId: z.string().min(1).max(128), bullAttempt: z.number().int().min(0) });
const progressSchema = z.object({ attemptId: z.string().uuid(), progress: z.number().min(0).max(100), message: z.string().max(200).optional() });
const completeSchema = z.object({
  attemptId: z.string().uuid(),
  durationMs: z.number().int().min(0),
  summary: z.record(z.unknown()),
  artifact: z
    .object({
      base64: z.string().max(15_000_000),
      contentType: z.enum(['application/pdf', 'application/gzip', 'application/json']),
      fileName: z.string().min(1).max(160),
    })
    .optional(),
});
const failSchema = z.object({
  attemptId: z.string().uuid(),
  durationMs: z.number().int().min(0),
  errorCode: z.string().min(1).max(64),
  errorMessage: z.string().max(5000),
  retryable: z.boolean(),
  willRetry: z.boolean(),
  nextRetryDelayMs: z.number().int().min(0).optional(),
});

/** Worker-only API. Never routed by the gateway. */
export function createInternalRoutes(deps: { env: Env; lifecycle: LifecycleService }): Router {
  const { lifecycle } = deps;
  const router = express.Router();
  router.use(requireInternalToken(deps.env.INTERNAL_SERVICE_TOKEN));
  router.use(express.json({ limit: deps.env.INTERNAL_BODY_LIMIT }));

  router.post('/tasks/:id/start', async (req, res) => {
    res.json(await lifecycle.start(parse(idSchema, req.params.id), parse(startSchema, req.body)));
  });
  router.post('/tasks/:id/progress', async (req, res) => {
    await lifecycle.progress(parse(idSchema, req.params.id), parse(progressSchema, req.body));
    res.status(204).end();
  });
  router.post('/tasks/:id/complete', async (req, res) => {
    await lifecycle.complete(parse(idSchema, req.params.id), parse(completeSchema, req.body));
    res.status(204).end();
  });
  router.post('/tasks/:id/fail', async (req, res) => {
    res.json(await lifecycle.fail(parse(idSchema, req.params.id), parse(failSchema, req.body)));
  });
  return router;
}
