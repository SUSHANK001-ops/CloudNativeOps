import { defineConfig } from 'vitest/config';
import { sharedPackageAliases } from '../../vitest.shared.mts';

/** Runtime tests use the disposable Redis from docker-compose.test.yml. */
export default defineConfig({
  resolve: { alias: sharedPackageAliases },
  test: {
    fileParallelism: false,
    testTimeout: 40_000,
    hookTimeout: 30_000,
    env: { NODE_ENV: 'test', LOG_LEVEL: 'silent' },
  },
});
