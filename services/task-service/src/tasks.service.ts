import { createHash } from 'node:crypto';
import {
  ERROR_CODES,
  TASK_QUEUE,
  TASK_STATUSES,
  TASK_TYPES,
  buildJobId,
  createTaskRequestSchema,
  type AccessTokenClaims,
  type ListTasksQuery,
  type QueueName,
  type TaskStatsDto,
  type TaskStatus,
  type TaskType,
} from '@taskflow/shared-types';
import { AppError, validationError, type Logger } from '@taskflow/shared-utils';
import { Prisma, prisma, type Task } from './db';
import type { Env } from './config';
import type { TaskQueues } from './queue';
import type { TaskMetrics } from './metrics';

export const OUTBOX_ENQUEUE = 'task.enqueue';

export interface EnqueuePayload {
  taskId: string;
  type: TaskType;
  queue: QueueName;
  enqueueSequence: number;
  maxAttempts: number;
}

type Tx = Prisma.TransactionClient;

export function writeEnqueueOutbox(tx: Tx, task: Pick<Task, 'id' | 'type' | 'queue' | 'enqueueSequence' | 'maxAttempts'>) {
  const payload: EnqueuePayload = {
    taskId: task.id,
    type: task.type,
    queue: task.queue as QueueName,
    enqueueSequence: task.enqueueSequence,
    maxAttempts: task.maxAttempts,
  };
  return tx.outboxEvent.create({ data: { aggregateId: task.id, eventType: OUTBOX_ENQUEUE, payload: payload as unknown as Prisma.InputJsonValue } });
}

const isAdmin = (user: AccessTokenClaims) => user.role === 'ADMIN';

export class TasksService {
  constructor(
    private readonly deps: {
      env: Env;
      logger: Logger;
      queues: TaskQueues;
      metrics: TaskMetrics;
      onOutboxWrite?: () => void;
    },
  ) {}

  /** Loads a task the caller may see. Returns 404 for other users' tasks so IDs cannot be probed. */
  async getOwned(user: AccessTokenClaims, id: string, include?: Prisma.TaskInclude) {
    const task = await prisma.task.findUnique({ where: { id }, include });
    if (!task || (task.userId !== user.sub && !isAdmin(user))) throw AppError.notFound('Task not found');
    return task;
  }

  async create(user: AccessTokenClaims, body: unknown, idempotencyKey: string | undefined): Promise<{ task: Task; replayed: boolean }> {
    const parsed = createTaskRequestSchema.safeParse(body);
    if (!parsed.success) throw validationError(parsed.error, 'Task request validation failed');
    const request = parsed.data;

    if (request.type === 'CPU_BENCHMARK' && request.input.failFirstAttempts > 0 && !this.deps.env.ALLOW_FAULT_INJECTION) {
      throw AppError.badRequest('Fault injection is disabled on this deployment', [{ path: 'input.failFirstAttempts', message: 'must be 0' }]);
    }

    const canonical = JSON.stringify({ type: request.type, name: request.name ?? null, input: request.input });
    const requestHash = createHash('sha256').update(canonical).digest('hex');
    const inputJson = JSON.stringify(request.input);

    if (idempotencyKey) {
      const existing = await this.findByIdempotencyKey(user.sub, idempotencyKey, requestHash);
      if (existing) return { task: existing, replayed: true };
    }

    try {
      const task = await prisma.$transaction(async (tx) => {
        const created = await tx.task.create({
          data: {
            userId: user.sub,
            name: request.name || null,
            type: request.type,
            queue: TASK_QUEUE[request.type],
            input: request.input as Prisma.InputJsonValue,
            inputSizeBytes: Buffer.byteLength(inputJson),
            idempotencyKey: idempotencyKey ?? null,
            requestHash,
            maxAttempts: this.deps.env.TASK_MAX_ATTEMPTS,
            queuedAt: new Date(),
          },
        });
        await tx.taskEvent.create({
          data: { taskId: created.id, type: 'CREATED', message: 'Task submitted', metadata: { queue: created.queue } },
        });
        await writeEnqueueOutbox(tx, created);
        return created;
      });
      this.deps.metrics.tasksCreated.inc({ type: task.type });
      this.deps.onOutboxWrite?.();
      return { task, replayed: false };
    } catch (err) {
      // Two concurrent requests with the same key: the loser returns the winner's task.
      if (idempotencyKey && err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        const existing = await this.findByIdempotencyKey(user.sub, idempotencyKey, requestHash);
        if (existing) return { task: existing, replayed: true };
      }
      throw err;
    }
  }

  private async findByIdempotencyKey(userId: string, key: string, requestHash: string): Promise<Task | null> {
    const existing = await prisma.task.findUnique({ where: { userId_idempotencyKey: { userId, idempotencyKey: key } } });
    if (!existing) return null;
    if (existing.requestHash !== requestHash) {
      throw AppError.conflict('Idempotency-Key was already used with a different request body', ERROR_CODES.IDEMPOTENCY_KEY_REUSED, {
        taskId: existing.id,
      });
    }
    return existing;
  }

  async list(user: AccessTokenClaims, query: ListTasksQuery) {
    if (query.scope === 'all' && !isAdmin(user)) throw AppError.forbidden('Only administrators can list all tasks');
    const where: Prisma.TaskWhereInput = {};
    if (query.scope !== 'all') where.userId = user.sub;
    if (query.status?.length) where.status = { in: query.status };
    if (query.type) where.type = query.type;
    if (query.queue) where.queue = query.queue;
    if (query.q) {
      const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(query.q);
      where.OR = uuid ? [{ id: query.q }] : [{ name: { contains: query.q, mode: 'insensitive' } }];
    }
    const nullable = query.sortBy === 'startedAt' || query.sortBy === 'durationMs';
    const orderBy: Prisma.TaskOrderByWithRelationInput[] = [
      nullable ? { [query.sortBy]: { sort: query.sortOrder, nulls: 'last' } } : { [query.sortBy]: query.sortOrder },
      { id: 'asc' },
    ];
    const [total, tasks] = await prisma.$transaction([
      prisma.task.count({ where }),
      prisma.task.findMany({ where, orderBy, skip: (query.page - 1) * query.pageSize, take: query.pageSize }),
    ]);
    return {
      tasks,
      pagination: { page: query.page, pageSize: query.pageSize, total, totalPages: Math.max(1, Math.ceil(total / query.pageSize)) },
    };
  }

  async cancel(user: AccessTokenClaims, id: string): Promise<Task> {
    const task = await this.getOwned(user, id);
    const updated = await prisma.$transaction(async (tx) => {
      const changed = await tx.task.updateMany({
        where: { id: task.id, status: 'PENDING' },
        data: { status: 'CANCELLED', completedAt: new Date(), progressMessage: null },
      });
      if (changed.count === 0) return null;
      // Unpublished enqueue events are no longer needed.
      await tx.outboxEvent.updateMany({
        where: { aggregateId: task.id, publishedAt: null },
        data: { publishedAt: new Date(), lastError: 'skipped: task cancelled before publish' },
      });
      await tx.taskEvent.create({ data: { taskId: task.id, type: 'CANCELLED', message: 'Task cancelled by user', metadata: { actorId: user.sub } } });
      return tx.task.findUniqueOrThrow({ where: { id: task.id } });
    });
    if (!updated) {
      const current = await prisma.task.findUniqueOrThrow({ where: { id: task.id } });
      throw AppError.conflict(`Only pending tasks can be cancelled; task is ${current.status}`, ERROR_CODES.INVALID_TRANSITION, {
        status: current.status,
      });
    }
    this.deps.metrics.taskTransitions.inc({ type: updated.type, to: 'CANCELLED' });
    await this.removeQueuedJob(updated);
    return updated;
  }

  /** Best effort: a job that is already locked by a worker cannot be removed; the worker will skip it. */
  private async removeQueuedJob(task: Task): Promise<void> {
    try {
      const job = await this.deps.queues[task.queue as QueueName].getJob(buildJobId(task.id, task.enqueueSequence));
      await job?.remove();
    } catch (err) {
      this.deps.logger.debug({ err, taskId: task.id }, 'Could not remove cancelled job from queue');
    }
  }

  async retry(user: AccessTokenClaims, id: string): Promise<Task> {
    const task = await this.getOwned(user, id);
    const updated = await prisma.$transaction(async (tx) => {
      const changed = await tx.task.updateMany({
        where: { id: task.id, status: 'FAILED' },
        data: {
          status: 'PENDING',
          enqueueSequence: { increment: 1 },
          progress: 0,
          progressMessage: null,
          errorCode: null,
          errorMessage: null,
          currentAttemptId: null,
          workerId: null,
          startedAt: null,
          completedAt: null,
          durationMs: null,
          lastHeartbeatAt: null,
          queuedAt: new Date(),
        },
      });
      if (changed.count === 0) return null;
      const fresh = await tx.task.findUniqueOrThrow({ where: { id: task.id } });
      await tx.taskEvent.create({
        data: { taskId: task.id, type: 'RETRY_REQUESTED', message: 'Manual retry requested', metadata: { actorId: user.sub, enqueueSequence: fresh.enqueueSequence } },
      });
      await writeEnqueueOutbox(tx, fresh);
      return fresh;
    });
    if (!updated) {
      const current = await prisma.task.findUniqueOrThrow({ where: { id: task.id } });
      throw AppError.conflict(`Only failed tasks can be retried; task is ${current.status}`, ERROR_CODES.INVALID_TRANSITION, {
        status: current.status,
      });
    }
    this.deps.metrics.taskTransitions.inc({ type: updated.type, to: 'PENDING' });
    this.deps.onOutboxWrite?.();
    return updated;
  }

  async stats(user: AccessTokenClaims, scope: 'mine' | 'all'): Promise<TaskStatsDto> {
    if (scope === 'all' && !isAdmin(user)) throw AppError.forbidden('Only administrators can view global statistics');
    const userFilter = scope === 'all' ? Prisma.empty : Prisma.sql`AND user_id = ${user.sub}::uuid`;
    const where: Prisma.TaskWhereInput = scope === 'all' ? {} : { userId: user.sub };
    const dayAgo = new Date(Date.now() - 86_400_000);

    const [byStatusRows, byTypeRows, durations, completed24h, failed24h] = await Promise.all([
      prisma.task.groupBy({ by: ['status'], where, _count: { _all: true } }),
      prisma.task.groupBy({ by: ['type'], where, _count: { _all: true } }),
      prisma.$queryRaw<Array<{ avg: number | null; p95: number | null }>>`
        SELECT avg(duration_ms)::float8 AS avg,
               percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms)::float8 AS p95
        FROM tasks WHERE status = 'COMPLETED' AND duration_ms IS NOT NULL ${userFilter}`,
      prisma.task.count({ where: { ...where, status: 'COMPLETED', completedAt: { gte: dayAgo } } }),
      prisma.task.count({ where: { ...where, status: 'FAILED', completedAt: { gte: dayAgo } } }),
    ]);

    const byStatus = Object.fromEntries(TASK_STATUSES.map((s) => [s, 0])) as Record<TaskStatus, number>;
    for (const row of byStatusRows) byStatus[row.status] = row._count._all;
    const byType = Object.fromEntries(TASK_TYPES.map((t) => [t, 0])) as Record<TaskType, number>;
    for (const row of byTypeRows) byType[row.type] = row._count._all;

    const settled = byStatus.COMPLETED + byStatus.FAILED;
    return {
      total: Object.values(byStatus).reduce((a, b) => a + b, 0),
      byStatus,
      byType,
      successRate: settled > 0 ? byStatus.COMPLETED / settled : null,
      averageDurationMs: durations[0]?.avg ?? null,
      p95DurationMs: durations[0]?.p95 ?? null,
      window: { completed24h, failed24h },
    };
  }
}
