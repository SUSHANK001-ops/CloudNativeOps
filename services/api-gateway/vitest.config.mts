import { defineConfig } from 'vitest/config';
import { sharedPackageAliases } from '../../vitest.shared.mts';

/** Upstream URLs are placeholders; tests start stub upstreams on random ports and override them. */
export default defineConfig({
  resolve: { alias: sharedPackageAliases },
  test: {
    fileParallelism: false,
    testTimeout: 15_000,
    env: {
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      AUTH_SERVICE_URL: 'http://127.0.0.1:1',
      TASK_SERVICE_URL: 'http://127.0.0.1:1',
      REDIS_URL: process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:56380/3',
      JWT_ACCESS_SECRET: 'test-only-access-secret-0123456789abcdefghijkl',
      AUTH_RATE_LIMIT_MAX: '3',
      UPSTREAM_TIMEOUT_MS: '1000',
      MAX_BODY_BYTES: '2048',
    },
  },
});
