import { fileURLToPath } from 'node:url';

/**
 * Resolve the workspace packages from their TypeScript source during tests, so
 * `npm test` works on a clean checkout without first running `npm run build`
 * (the packages' `main`/`types` point at `dist`, which CI has not built).
 */
const fromSource = (rel: string) => fileURLToPath(new URL(rel, import.meta.url));

export const sharedPackageAliases = {
  '@taskflow/shared-types': fromSource('./packages/shared-types/src/index.ts'),
  '@taskflow/shared-utils': fromSource('./packages/shared-utils/src/index.ts'),
};
