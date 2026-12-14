#!/usr/bin/env node
// Creates .env from .env.example, replacing each <generate> placeholder with a
// random URL-safe secret. Refuses to overwrite an existing .env unless --force.
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const target = path.join(root, '.env');
if (existsSync(target) && !process.argv.includes('--force')) {
  console.error('.env already exists. Re-run with --force to replace it (this invalidates existing database passwords).');
  process.exit(1);
}
const template = readFileSync(path.join(root, '.env.example'), 'utf8');
const output = template.replace(/<generate>/g, () => randomBytes(36).toString('base64url'));
writeFileSync(target, output, { mode: 0o600 });
console.log('Wrote .env with freshly generated secrets.');
