import os from 'node:os';
import { z } from 'zod';
import { QUEUE_NAMES } from '@taskflow/shared-types';
import { commonEnvShape, loadEnv, secretString } from '@taskflow/shared-utils';

export const env = loadEnv({
  ...commonEnvShape,
  PORT: z.coerce.number().int().default(4003),
  REDIS_URL: z.string().url(),
  TASK_SERVICE_URL: z.string().url(),
  INTERNAL_SERVICE_TOKEN: secretString('INTERNAL_SERVICE_TOKEN'),
  WORKER_ID: z.string().min(1).max(100).default(`${os.hostname()}-${process.pid}`),
  WORKER_QUEUES: z
    .string()
    .default(QUEUE_NAMES.join(','))
    .transform((v) => v.split(',').map((s) => s.trim()).filter(Boolean))
    .pipe(z.array(z.enum(QUEUE_NAMES)).min(1)),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(32).default(2),
  /** How long a job lock lasts without renewal before BullMQ treats the job as stalled. */
  JOB_LOCK_DURATION_MS: z.coerce.number().int().min(5000).default(30_000),
  STALLED_CHECK_INTERVAL_MS: z.coerce.number().int().min(5000).default(30_000),
  MAX_STALLED_COUNT: z.coerce.number().int().min(0).max(10).default(2),
  HEARTBEAT_INTERVAL_MS: z.coerce.number().int().min(1000).default(5000),
  SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().min(1000).default(25_000),
});

export type Env = typeof env;
export const SERVICE_NAME = 'worker-service';
export const SERVICE_VERSION = process.env.APP_VERSION ?? '1.0.0';
