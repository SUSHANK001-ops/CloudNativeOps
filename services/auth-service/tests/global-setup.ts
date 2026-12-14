import { execSync } from 'node:child_process';
import path from 'node:path';

/** Applies the real migrations to a clean test database before the suite runs. */
export default function setup(): void {
  const cwd = path.resolve(__dirname, '..');
  execSync('npx prisma migrate reset --force --skip-generate --skip-seed', {
    cwd,
    stdio: 'pipe',
    env: { ...process.env, DATABASE_URL: process.env.DATABASE_URL },
  });
}
