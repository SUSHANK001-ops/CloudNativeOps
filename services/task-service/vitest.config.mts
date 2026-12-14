import { defineConfig } from 'vitest/config';
import { sharedPackageAliases } from '../../vitest.shared.mts';

/** Runs against the disposable PostgreSQL and Redis from docker-compose.test.yml. */
export default defineConfig({
  resolve: { alias: sharedPackageAliases },
  test: {
    globalSetup: ['./tests/global-setup.ts'],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
    env: {
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL: process.env.TASK_TEST_DATABASE_URL ?? 'postgresql://taskflow_test:taskflow_test@127.0.0.1:55433/tasks_test?schema=public',
      REDIS_URL: process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:56380/1',
      JWT_ACCESS_SECRET: 'test-only-access-secret-0123456789abcdefghijkl',
      INTERNAL_SERVICE_TOKEN: 'test-only-internal-token-0123456789abcdefghij',
      ALLOW_FAULT_INJECTION: 'true',
      BACKGROUND_JOBS_ENABLED: 'false',
    },
  },
});
