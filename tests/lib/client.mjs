// Minimal HTTP client for black-box tests against the running stack.
// Uses only Node built-ins so the tests need no install step.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';

export const BASE_URL = process.env.TASKFLOW_URL ?? 'http://127.0.0.1:8080';

export class Session {
  constructor() {
    this.accessToken = null;
    this.cookie = null;
  }

  async request(method, path, { body, headers = {}, raw = false } = {}) {
    const h = { accept: 'application/json', ...headers };
    if (body !== undefined) h['content-type'] = 'application/json';
    if (this.accessToken) h.authorization = `Bearer ${this.accessToken}`;
    if (this.cookie) h.cookie = this.cookie;
    const res = await fetch(`${BASE_URL}/api/v1${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    const setCookie = res.headers.getSetCookie?.() ?? [];
    for (const c of setCookie) if (c.startsWith('tf_refresh=')) this.cookie = c.split(';')[0];
    if (raw) return res;
    const text = await res.text();
    let json;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = text;
    }
    return { status: res.status, headers: res.headers, body: json };
  }

  async register(prefix = 'smoke') {
    const email = `${prefix}-${randomUUID().slice(0, 8)}@example.test`;
    const password = `Pw-${randomUUID().slice(0, 12)}9`;
    const res = await this.request('POST', '/auth/register', { body: { email, password, displayName: `${prefix} user` } });
    if (res.status !== 201) throw new Error(`register failed: ${res.status} ${JSON.stringify(res.body)}`);
    this.accessToken = res.body.accessToken;
    return { email, password, user: res.body.user };
  }

  async login(email, password) {
    const res = await this.request('POST', '/auth/login', { body: { email, password } });
    if (res.status !== 200) throw new Error(`login failed: ${res.status}`);
    this.accessToken = res.body.accessToken;
    return res.body;
  }

  async submit(body, key = `test-${randomUUID()}`) {
    const res = await this.request('POST', '/tasks', { body, headers: { 'idempotency-key': key } });
    if (res.status !== 201 && res.status !== 200) throw new Error(`submit failed: ${res.status} ${JSON.stringify(res.body)}`);
    return res.body;
  }

  /** Polls until the task reaches one of `statuses` or the deadline passes. */
  async waitFor(taskId, statuses = ['COMPLETED', 'FAILED', 'CANCELLED'], timeoutMs = 90_000) {
    const deadline = Date.now() + timeoutMs;
    let last;
    while (Date.now() < deadline) {
      const res = await this.request('GET', `/tasks/${taskId}`);
      last = res.body;
      if (res.status === 200 && statuses.includes(last.status)) return last;
      await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error(`task ${taskId} did not reach ${statuses.join('|')} in ${timeoutMs} ms (last: ${last?.status})`);
  }
}

/** Runs SQL inside the postgres container as the task-service role. */
export function psqlTasks(sql) {
  return execFileSync(
    'docker',
    ['compose', 'exec', '-T', 'postgres', 'sh', '-c', `PGPASSWORD="$TASK_DB_PASSWORD" psql -h 127.0.0.1 -U taskflow_tasks -d taskflow_tasks -At -F '|' -c "$0"`, sql],
    { encoding: 'utf8' },
  ).trim();
}

export function compose(...args) {
  return execFileSync('docker', ['compose', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
