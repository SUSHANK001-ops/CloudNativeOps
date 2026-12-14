import type { NextFunction, Request, Response } from 'express';
import type { Redis } from 'ioredis';
import type { Logger } from '@taskflow/shared-utils';

/**
 * Per-minute API latency aggregates in Redis, shared across gateway replicas.
 * Each minute is one hash: request count, latency sum, error count and
 * cumulative histogram buckets, from which p95 is estimated.
 */
export const LATENCY_BUCKETS_MS = [25, 50, 100, 250, 500, 1000, 2500, 5000] as const;
const keyFor = (minute: number) => `taskflow:metrics:api:${minute}`;
const RETENTION_SECONDS = 25 * 3600;

export function latencyRecorder(redis: Redis, logger: Logger) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.path.startsWith('/api/v1/')) return next();
    const started = process.hrtime.bigint();
    res.on('finish', () => {
      const ms = Number(process.hrtime.bigint() - started) / 1e6;
      const minute = Math.floor(Date.now() / 60_000) * 60_000;
      const key = keyFor(minute);
      const bucket = LATENCY_BUCKETS_MS.find((b) => ms <= b);
      const multi = redis.multi().hincrby(key, 'count', 1).hincrbyfloat(key, 'sumMs', ms.toFixed(3));
      multi.hincrby(key, bucket ? `le_${bucket}` : 'le_inf', 1);
      if (res.statusCode >= 500) multi.hincrby(key, 'errors', 1);
      multi.expire(key, RETENTION_SECONDS);
      multi.exec().catch((err) => logger.debug({ err: (err as Error).message }, 'Latency sample not recorded'));
    });
    next();
  };
}

function percentile(hash: Record<string, string>, count: number, p: number): number | null {
  if (count === 0) return null;
  const target = count * p;
  let cumulative = 0;
  let lower = 0;
  for (const upper of LATENCY_BUCKETS_MS) {
    const inBucket = Number(hash[`le_${upper}`] ?? 0);
    if (cumulative + inBucket >= target && inBucket > 0) {
      // Linear interpolation inside the bucket.
      return Math.round(lower + ((target - cumulative) / inBucket) * (upper - lower));
    }
    cumulative += inBucket;
    lower = upper;
  }
  return LATENCY_BUCKETS_MS.at(-1)!;
}

const RANGES = { '15m': 15, '1h': 60, '6h': 360, '24h': 1440 } as const;
export type LatencyRange = keyof typeof RANGES;
export const latencyRanges = Object.keys(RANGES) as LatencyRange[];

export async function latencySeries(redis: Redis, range: LatencyRange) {
  const minutes = RANGES[range];
  const bucketMinutes = minutes <= 60 ? 1 : minutes <= 360 ? 5 : 15;
  const now = Math.floor(Date.now() / 60_000) * 60_000;
  const keys = Array.from({ length: minutes }, (_, i) => now - (minutes - 1 - i) * 60_000);
  const pipeline = redis.pipeline();
  for (const minute of keys) pipeline.hgetall(keyFor(minute));
  const results = (await pipeline.exec()) ?? [];

  const points: Array<{ t: string; requests: number; avgMs: number | null; p95Ms: number | null; errorRate: number | null }> = [];
  for (let i = 0; i < keys.length; i += bucketMinutes) {
    const merged: Record<string, string> = {};
    for (let j = i; j < Math.min(i + bucketMinutes, keys.length); j += 1) {
      const hash = (results[j]?.[1] ?? {}) as Record<string, string>;
      for (const [field, value] of Object.entries(hash)) merged[field] = String(Number(merged[field] ?? 0) + Number(value));
    }
    const count = Number(merged.count ?? 0);
    points.push({
      t: new Date(keys[i]!).toISOString(),
      requests: count,
      avgMs: count ? Math.round((Number(merged.sumMs) / count) * 10) / 10 : null,
      p95Ms: percentile(merged, count, 0.95),
      errorRate: count ? Math.round((Number(merged.errors ?? 0) / count) * 1000) / 10 : null,
    });
  }
  return { range, bucketSeconds: bucketMinutes * 60, points };
}
