import { defineConfig } from 'vitest/config';
import { sharedPackageAliases } from '../../vitest.shared.mts';

/**
 * Integration tests run against the disposable PostgreSQL started by
 * `npm run test:infra:up` (docker-compose.test.yml). They never touch the
 * development database.
 */
export default defineConfig({
  resolve: { alias: sharedPackageAliases },
  test: {
    globalSetup: ['./tests/global-setup.ts'],
    fileParallelism: false,
    testTimeout: 20_000,
    hookTimeout: 60_000,
    env: {
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL: process.env.AUTH_TEST_DATABASE_URL ?? 'postgresql://taskflow_test:taskflow_test@127.0.0.1:55433/auth_test?schema=public',
      JWT_ACCESS_SECRET: 'test-only-access-secret-0123456789abcdefghijkl',
      ACCESS_TOKEN_TTL_SECONDS: '900',
      BCRYPT_COST: '4',
    },
  },
});
