import { z } from 'zod';
import { booleanFromString, commonEnvShape, loadEnv, secretString } from '@taskflow/shared-utils';

export const env = loadEnv({
  ...commonEnvShape,
  PORT: z.coerce.number().int().default(4002),
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  JWT_ACCESS_SECRET: secretString('JWT_ACCESS_SECRET'),
  INTERNAL_SERVICE_TOKEN: secretString('INTERNAL_SERVICE_TOKEN'),
  JSON_BODY_LIMIT: z.string().default('3mb'),
  INTERNAL_BODY_LIMIT: z.string().default('16mb'),
  TASK_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(3),
  RETRY_BACKOFF_BASE_MS: z.coerce.number().int().min(100).default(2000),
  ALLOW_FAULT_INJECTION: booleanFromString.default(false),
  OUTBOX_POLL_INTERVAL_MS: z.coerce.number().int().min(50).default(500),
  RECONCILE_INTERVAL_MS: z.coerce.number().int().min(1000).default(30_000),
  /** A PROCESSING task without a heartbeat for this long is checked against the queue. */
  HEARTBEAT_STALE_MS: z.coerce.number().int().min(5000).default(120_000),
  /** A PENDING task older than this whose job is missing from Redis is re-enqueued. */
  PENDING_RECONCILE_AFTER_MS: z.coerce.number().int().min(1000).default(60_000),
  QUEUE_SAMPLE_INTERVAL_MS: z.coerce.number().int().min(1000).default(15_000),
  BACKGROUND_JOBS_ENABLED: booleanFromString.default(true),
});

export type Env = typeof env;
export const SERVICE_NAME = 'task-service';
export const SERVICE_VERSION = process.env.APP_VERSION ?? '1.0.0';
