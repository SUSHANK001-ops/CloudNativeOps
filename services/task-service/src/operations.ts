import {
  QUEUE_NAMES,
  WORKER_REGISTRY_KEY,
  queueDepthSeriesKey,
  workerHeartbeatKey,
  type QueueName,
  type QueueStatsDto,
  type TimeSeriesResponse,
  type WorkerDto,
  type WorkerHeartbeat,
} from '@taskflow/shared-types';
import type { Logger } from '@taskflow/shared-utils';
import type { Redis } from 'ioredis';
import { Prisma, prisma } from './db';
import type { TaskQueues } from './queue';
import type { TaskMetrics } from './metrics';

/** A worker that has not reported for this long is shown as unresponsive. */
export const HEARTBEAT_STALE_AFTER_MS = 15_000;
/** Workers that stopped or went silent are hidden after this long. */
const WORKER_RETENTION_MS = 10 * 60_000;
const SERIES_RETENTION_MS = 24 * 3600_000;

export const RANGES = {
  '15m': { seconds: 900, bucket: 30 },
  '1h': { seconds: 3600, bucket: 60 },
  '6h': { seconds: 21_600, bucket: 300 },
  '24h': { seconds: 86_400, bucket: 900 },
} as const;
export type RangeKey = keyof typeof RANGES;

interface DepthSample {
  t: number;
  waiting: number;
  active: number;
  delayed: number;
}

export class OperationsService {
  private samplerTimer: NodeJS.Timeout | null = null;

  constructor(private readonly deps: { queues: TaskQueues; redis: Redis; logger: Logger; metrics: TaskMetrics; sampleIntervalMs: number }) {}

  // ------------------------------------------------------------------ workers
  async workers(): Promise<WorkerDto[]> {
    const now = Date.now();
    await this.deps.redis.zremrangebyscore(WORKER_REGISTRY_KEY, '-inf', now - WORKER_RETENTION_MS);
    const ids = await this.deps.redis.zrange(WORKER_REGISTRY_KEY, 0, -1);
    if (ids.length === 0) return [];
    const docs = await this.deps.redis.mget(ids.map(workerHeartbeatKey));
    const workers: WorkerDto[] = [];
    for (const raw of docs) {
      if (!raw) continue;
      const hb = JSON.parse(raw) as WorkerHeartbeat;
      const age = now - Date.parse(hb.lastHeartbeatAt);
      const finished = hb.completedJobs + hb.failedJobs;
      workers.push({
        workerId: hb.workerId,
        hostname: hb.hostname,
        status: hb.status !== 'stopped' && age > HEARTBEAT_STALE_AFTER_MS ? 'unresponsive' : hb.status,
        queues: hb.queues,
        concurrency: hb.concurrency,
        activeJobs: hb.status === 'stopped' ? 0 : hb.activeJobs,
        completedJobs: hb.completedJobs,
        failedJobs: hb.failedJobs,
        jobsLastMinute: hb.jobsLastMinute,
        averageExecutionMs: finished > 0 ? Math.round(hb.totalProcessingMs / finished) : null,
        startedAt: hb.startedAt,
        lastHeartbeatAt: hb.lastHeartbeatAt,
        memoryRssBytes: hb.memoryRssBytes,
        version: hb.version,
      });
    }
    return workers.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  }

  // ------------------------------------------------------------------- queues
  async queues(): Promise<QueueStatsDto[]> {
    const [workers, dbStats] = await Promise.all([this.workers(), this.queueDbStats()]);
    return Promise.all(
      QUEUE_NAMES.map(async (name) => {
        const queue = this.deps.queues[name];
        const [counts, paused] = await Promise.all([queue.getJobCounts('waiting', 'active', 'delayed', 'prioritized'), queue.isPaused()]);
        const db = dbStats.get(name);
        return {
          name,
          waiting: (counts.waiting ?? 0) + (counts.prioritized ?? 0),
          active: counts.active ?? 0,
          delayed: counts.delayed ?? 0,
          paused,
          completed24h: db?.completed24h ?? 0,
          failed24h: db?.failed24h ?? 0,
          processingRatePerMin: db ? Math.round((db.finished5m / 5) * 10) / 10 : 0,
          averageWaitMs: db?.avgWaitMs ?? null,
          workerCount: workers.filter((w) => (w.status === 'idle' || w.status === 'busy') && w.queues.includes(name)).length,
        };
      }),
    );
  }

  private async queueDbStats() {
    const rows = await prisma.$queryRaw<
      Array<{ queue: string; completed24h: number; failed24h: number; finished5m: number; avgWaitMs: number | null }>
    >`
      SELECT q.queue,
        (SELECT count(*)::int FROM tasks t WHERE t.queue = q.queue AND t.status = 'COMPLETED' AND t.completed_at > now() - interval '24 hours') AS "completed24h",
        (SELECT count(*)::int FROM tasks t WHERE t.queue = q.queue AND t.status = 'FAILED' AND t.completed_at > now() - interval '24 hours') AS "failed24h",
        (SELECT count(*)::int FROM task_attempts a WHERE a.queue = q.queue AND a.finished_at > now() - interval '5 minutes') AS "finished5m",
        (SELECT avg(GREATEST(0, EXTRACT(EPOCH FROM (a.started_at - a.queued_at)) * 1000))::float8 FROM task_attempts a
           WHERE a.queue = q.queue AND a.queued_at IS NOT NULL AND a.started_at > now() - interval '1 hour') AS "avgWaitMs"
      FROM unnest(${[...QUEUE_NAMES]}::text[]) AS q(queue)`;
    return new Map(rows.map((r) => [r.queue as QueueName, r]));
  }

  // ------------------------------------------------------------- time series
  async throughput(range: RangeKey): Promise<TimeSeriesResponse> {
    const { seconds, bucket } = RANGES[range];
    const rows = await prisma.$queryRaw<Array<{ t: Date; succeeded: number; failed: number; tasksCompleted: number; tasksFailed: number }>>`
      WITH buckets AS (
        SELECT generate_series(
          date_bin(${`${bucket} seconds`}::interval, now() - ${`${seconds} seconds`}::interval, 'epoch'::timestamptz),
          now(), ${`${bucket} seconds`}::interval) AS t
      )
      SELECT b.t,
        (SELECT count(*)::int FROM task_attempts a WHERE a.finished_at >= b.t AND a.finished_at < b.t + ${`${bucket} seconds`}::interval AND a.status = 'SUCCEEDED') AS succeeded,
        (SELECT count(*)::int FROM task_attempts a WHERE a.finished_at >= b.t AND a.finished_at < b.t + ${`${bucket} seconds`}::interval AND a.status IN ('FAILED', 'ABANDONED')) AS failed,
        (SELECT count(*)::int FROM tasks t WHERE t.completed_at >= b.t AND t.completed_at < b.t + ${`${bucket} seconds`}::interval AND t.status = 'COMPLETED') AS "tasksCompleted",
        (SELECT count(*)::int FROM tasks t WHERE t.completed_at >= b.t AND t.completed_at < b.t + ${`${bucket} seconds`}::interval AND t.status = 'FAILED') AS "tasksFailed"
      FROM buckets b ORDER BY b.t`;
    return {
      range,
      bucketSeconds: bucket,
      points: rows.map((r) => {
        const settled = r.tasksCompleted + r.tasksFailed;
        return {
          t: r.t.toISOString(),
          succeeded: r.succeeded,
          failed: r.failed,
          tasksCompleted: r.tasksCompleted,
          tasksFailed: r.tasksFailed,
          successRate: settled > 0 ? Math.round((r.tasksCompleted / settled) * 1000) / 10 : null,
        };
      }),
    };
  }

  async durations(range: RangeKey): Promise<TimeSeriesResponse> {
    const { seconds, bucket } = RANGES[range];
    const rows = await prisma.$queryRaw<Array<{ t: Date; avgMs: number | null; p95Ms: number | null; count: number }>>`
      WITH buckets AS (
        SELECT generate_series(
          date_bin(${`${bucket} seconds`}::interval, now() - ${`${seconds} seconds`}::interval, 'epoch'::timestamptz),
          now(), ${`${bucket} seconds`}::interval) AS t
      )
      SELECT b.t, avg(a.duration_ms)::float8 AS "avgMs",
        percentile_cont(0.95) WITHIN GROUP (ORDER BY a.duration_ms)::float8 AS "p95Ms",
        count(a.id)::int AS count
      FROM buckets b
      LEFT JOIN task_attempts a ON a.status = 'SUCCEEDED' AND a.finished_at >= b.t AND a.finished_at < b.t + ${`${bucket} seconds`}::interval
      GROUP BY b.t ORDER BY b.t`;
    return {
      range,
      bucketSeconds: bucket,
      points: rows.map((r) => ({
        t: r.t.toISOString(),
        avgMs: r.avgMs === null ? null : Math.round(r.avgMs),
        p95Ms: r.p95Ms === null ? null : Math.round(r.p95Ms),
        count: r.count,
      })),
    };
  }

  async durationsByType(range: RangeKey) {
    const { seconds } = RANGES[range];
    const rows = await prisma.$queryRaw<Array<{ type: string; avgMs: number; p95Ms: number; count: number }>>`
      SELECT t.type::text AS type, avg(a.duration_ms)::float8 AS "avgMs",
        percentile_cont(0.95) WITHIN GROUP (ORDER BY a.duration_ms)::float8 AS "p95Ms", count(*)::int AS count
      FROM task_attempts a JOIN tasks t ON t.id = a.task_id
      WHERE a.status = 'SUCCEEDED' AND a.finished_at > now() - ${`${seconds} seconds`}::interval
      GROUP BY t.type ORDER BY t.type`;
    return { range, data: rows.map((r) => ({ ...r, avgMs: Math.round(r.avgMs), p95Ms: Math.round(r.p95Ms) })) };
  }

  async workerActivity(range: RangeKey) {
    const { seconds } = RANGES[range];
    const rows = await prisma.$queryRaw<Array<{ workerId: string; succeeded: number; failed: number; avgMs: number | null }>>`
      SELECT worker_id AS "workerId",
        count(*) FILTER (WHERE status = 'SUCCEEDED')::int AS succeeded,
        count(*) FILTER (WHERE status IN ('FAILED', 'ABANDONED'))::int AS failed,
        avg(duration_ms) FILTER (WHERE status = 'SUCCEEDED')::float8 AS "avgMs"
      FROM task_attempts
      WHERE started_at > now() - ${`${seconds} seconds`}::interval
      GROUP BY worker_id ORDER BY succeeded DESC LIMIT 50`;
    return { range, data: rows.map((r) => ({ ...r, avgMs: r.avgMs === null ? null : Math.round(r.avgMs) })) };
  }

  async queueDepth(range: RangeKey): Promise<TimeSeriesResponse> {
    const { seconds, bucket } = RANGES[range];
    const since = Date.now() - seconds * 1000;
    const series = await Promise.all(
      QUEUE_NAMES.map(async (name) => {
        const raw = await this.deps.redis.zrangebyscore(queueDepthSeriesKey(name), since, '+inf');
        return [name, raw.map((r) => JSON.parse(r) as DepthSample)] as const;
      }),
    );
    // Downsample to the range bucket, keeping the maximum depth seen in each bucket.
    const bucketMs = bucket * 1000;
    const start = Math.floor(since / bucketMs) * bucketMs;
    const points = new Map<number, Record<string, number | string | null>>();
    for (let t = start; t <= Date.now(); t += bucketMs) {
      const point: Record<string, number | string | null> = { t: new Date(t).toISOString() };
      for (const name of QUEUE_NAMES) {
        point[`${name}Waiting`] = null;
        point[`${name}Active`] = null;
        point[`${name}Delayed`] = null;
      }
      points.set(t, point);
    }
    for (const [name, samples] of series) {
      for (const s of samples) {
        const key = Math.floor(s.t / bucketMs) * bucketMs;
        const point = points.get(key);
        if (!point) continue;
        point[`${name}Waiting`] = Math.max(Number(point[`${name}Waiting`] ?? 0), s.waiting);
        point[`${name}Active`] = Math.max(Number(point[`${name}Active`] ?? 0), s.active);
        point[`${name}Delayed`] = Math.max(Number(point[`${name}Delayed`] ?? 0), s.delayed);
      }
    }
    return { range, bucketSeconds: bucket, points: [...points.values()] as TimeSeriesResponse['points'] };
  }

  async recentEvents(scopeUserId: string | null, limit: number) {
    return prisma.taskEvent.findMany({
      where: scopeUserId ? { task: { userId: scopeUserId } } : {},
      orderBy: { createdAt: 'desc' },
      take: limit,
      include: { task: { select: { type: true, name: true } } },
    });
  }

  // ------------------------------------------------------------------ sampler
  /**
   * Records queue depth into a Redis sorted set every interval. A per-bucket
   * SET NX lock makes exactly one task-service replica write each sample.
   * Every replica updates its own Prometheus gauges.
   */
  startSampler(): void {
    const tick = () => this.sampleOnce().catch((err) => this.deps.logger.warn({ err }, 'Queue depth sampling failed'));
    void tick();
    this.samplerTimer = setInterval(tick, this.deps.sampleIntervalMs);
  }

  stopSampler(): void {
    if (this.samplerTimer) clearInterval(this.samplerTimer);
  }

  async sampleOnce(): Promise<void> {
    const interval = this.deps.sampleIntervalMs;
    const bucket = Math.floor(Date.now() / interval) * interval;
    const counts = await Promise.all(
      QUEUE_NAMES.map(async (name) => [name, await this.deps.queues[name].getJobCounts('waiting', 'active', 'delayed', 'prioritized', 'failed')] as const),
    );
    for (const [name, c] of counts) {
      this.deps.metrics.queueDepth.set({ queue: name, state: 'waiting' }, (c.waiting ?? 0) + (c.prioritized ?? 0));
      this.deps.metrics.queueDepth.set({ queue: name, state: 'active' }, c.active ?? 0);
      this.deps.metrics.queueDepth.set({ queue: name, state: 'delayed' }, c.delayed ?? 0);
      this.deps.metrics.queueDepth.set({ queue: name, state: 'failed' }, c.failed ?? 0);
    }
    const acquired = await this.deps.redis.set(`taskflow:sampler:lock:${bucket}`, '1', 'PX', interval * 2, 'NX');
    if (acquired !== 'OK') return;
    const pipeline = this.deps.redis.multi();
    for (const [name, c] of counts) {
      const sample: DepthSample = { t: bucket, waiting: (c.waiting ?? 0) + (c.prioritized ?? 0), active: c.active ?? 0, delayed: c.delayed ?? 0 };
      pipeline.zadd(queueDepthSeriesKey(name), bucket, JSON.stringify(sample));
      pipeline.zremrangebyscore(queueDepthSeriesKey(name), '-inf', Date.now() - SERIES_RETENTION_MS);
    }
    await pipeline.exec();
  }
}

export const rangeKeys = Object.keys(RANGES) as RangeKey[];
export { Prisma };
