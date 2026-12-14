import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

/** Resolve the shared packages from source so tests need no prior build. */
const sharedPackageAliases = {
  '@taskflow/shared-types': fileURLToPath(new URL('../../packages/shared-types/src/index.ts', import.meta.url)),
  '@taskflow/shared-utils': fileURLToPath(new URL('../../packages/shared-utils/src/index.ts', import.meta.url)),
};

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
