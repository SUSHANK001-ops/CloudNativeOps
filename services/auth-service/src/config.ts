import { z } from 'zod';
import { booleanFromString, commonEnvShape, loadEnv, secretString } from '@taskflow/shared-utils';

export const env = loadEnv({
  ...commonEnvShape,
  PORT: z.coerce.number().int().default(4001),
  DATABASE_URL: z.string().url(),
  JWT_ACCESS_SECRET: secretString('JWT_ACCESS_SECRET'),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().min(10).max(3600).default(900),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(7),
  BCRYPT_COST: z.coerce.number().int().min(4).max(15).default(12),
  COOKIE_SECURE: booleanFromString.default(false),
  COOKIE_PATH: z.string().default('/api/v1/auth'),
  BOOTSTRAP_ADMIN_EMAIL: z.string().email().optional().or(z.literal('').transform(() => undefined)),
  BOOTSTRAP_ADMIN_PASSWORD: z.string().optional(),
  JSON_BODY_LIMIT: z.string().default('16kb'),
});

export type Env = typeof env;
export const SERVICE_NAME = 'auth-service';
export const SERVICE_VERSION = process.env.APP_VERSION ?? '1.0.0';
export const REFRESH_COOKIE = 'tf_refresh';
