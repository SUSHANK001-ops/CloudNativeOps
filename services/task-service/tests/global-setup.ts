import { execSync } from 'node:child_process';
import path from 'node:path';
import type { TestProject } from 'vitest/node';

/** Applies the real migrations to a clean test database before the suite runs. */
export default function setup(project: TestProject): void {
  const env = { ...process.env, ...(project.config.env as Record<string, string>) };
  execSync('npx prisma migrate reset --force --skip-generate --skip-seed', { cwd: path.resolve(__dirname, '..'), stdio: 'pipe', env });
}
