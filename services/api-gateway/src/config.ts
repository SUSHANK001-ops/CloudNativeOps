import { z } from 'zod';
import { booleanFromString, commonEnvShape, loadEnv, secretString } from '@taskflow/shared-utils';

export const env = loadEnv({
  ...commonEnvShape,
  PORT: z.coerce.number().int().default(8080),
  /** Service discovery: plain URLs, which map directly to Kubernetes service DNS names later. */
  AUTH_SERVICE_URL: z.string().url(),
  TASK_SERVICE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  JWT_ACCESS_SECRET: secretString('JWT_ACCESS_SECRET'),
  CORS_ORIGINS: z
    .string()
    .default('http://localhost:3000,http://localhost:5173')
    .transform((v) => v.split(',').map((s) => s.trim()).filter(Boolean)),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(1),
  UPSTREAM_TIMEOUT_MS: z.coerce.number().int().min(1000).default(15_000),
  MAX_BODY_BYTES: z.coerce.number().int().min(1024).default(3 * 1024 * 1024),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).default(60_000),
  RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(600),
  AUTH_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).default(15 * 60_000),
  AUTH_RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(20),
  SWAGGER_ENABLED: booleanFromString.default(true),
});

export type Env = typeof env;
export const SERVICE_NAME = 'api-gateway';
export const SERVICE_VERSION = process.env.APP_VERSION ?? '1.0.0';
