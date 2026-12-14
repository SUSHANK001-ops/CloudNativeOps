import { execSync } from 'node:child_process';
import path from 'node:path';

export default function setup(): void {
  execSync('npx prisma migrate reset --force --skip-generate --skip-seed', { cwd: path.resolve(__dirname, '..'), stdio: 'pipe', env: process.env });
}
