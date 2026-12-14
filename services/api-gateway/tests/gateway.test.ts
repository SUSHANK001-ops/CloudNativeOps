import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { Redis } from 'ioredis';
import { createLogger, signAccessToken } from '@taskflow/shared-utils';
import { routeGroup } from '../src/routes-table';

const SECRET = 'test-only-access-secret-0123456789abcdefghijkl';
const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:56380/3';

interface Seen {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
}

/** Minimal upstream that records what the gateway forwarded. */
function upstream(name: string, seen: Seen[], delayMs = 0) {
  return http.createServer((req, res) => {
    seen.push({ method: req.method!, url: req.url!, headers: req.headers });
    if (req.url === '/ready') {
      res.writeHead(200).end('{}');
      return;
    }
    setTimeout(() => {
      if (req.url === '/v1/auth/login') {
        res.writeHead(401, { 'content-type': 'application/json' }).end('{"error":{"code":"INVALID_CREDENTIALS"}}');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ upstream: name, url: req.url }));
    }, delayMs);
  });
}

const authSeen: Seen[] = [];
const taskSeen: Seen[] = [];
const authServer = upstream('auth', authSeen);
const taskServer = upstream('task', taskSeen, 0);
let redis: Redis;
let app: import('express').Express;
const token = signAccessToken({ sub: '11111111-1111-4111-8111-111111111111', email: 'a@example.test', role: 'USER' }, SECRET, 900).token;

const listen = (s: http.Server) => new Promise<string>((r) => s.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${(s.address() as AddressInfo).port}`)));

beforeAll(async () => {
  const [authUrl, taskUrl] = await Promise.all([listen(authServer), listen(taskServer)]);
  Object.assign(process.env, {
    AUTH_SERVICE_URL: authUrl,
    TASK_SERVICE_URL: taskUrl,
    REDIS_URL,
    JWT_ACCESS_SECRET: SECRET,
    AUTH_RATE_LIMIT_MAX: '3',
    UPSTREAM_TIMEOUT_MS: '1000',
    MAX_BODY_BYTES: '2048',
    LOG_LEVEL: 'silent',
  });
  redis = new Redis(REDIS_URL, { maxRetriesPerRequest: 1 });
  await redis.flushdb();
  const { env } = await import('../src/config');
  const { createGateway } = await import('../src/app');
  app = createGateway({ env, logger: createLogger({ service: 'gw-test', level: 'silent' }), redis });
});

beforeEach(() => {
  authSeen.length = 0;
  taskSeen.length = 0;
});

afterAll(async () => {
  await redis.quit();
  authServer.close();
  taskServer.close();
});

describe('routing', () => {
  it('rewrites public paths to upstream paths and propagates the request ID', async () => {
    const res = await request(app).get('/api/v1/tasks?page=2').set('Authorization', `Bearer ${token}`).set('X-Request-Id', 'req-abcdef123');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ upstream: 'task', url: '/v1/tasks?page=2' });
    expect(res.headers['x-request-id']).toBe('req-abcdef123');
    expect(taskSeen[0]!.headers['x-request-id']).toBe('req-abcdef123');
  });

  it('routes auth and user paths to auth-service', async () => {
    const res = await request(app).post('/api/v1/auth/refresh').send({});
    expect(res.body.upstream).toBe('auth');
    expect(res.body.url).toBe('/v1/auth/refresh');
    const me = await request(app).get('/api/v1/users/me').set('Authorization', `Bearer ${token}`);
    expect(me.body.url).toBe('/v1/users/me');
  });

  it('never exposes internal routes or unknown prefixes', async () => {
    const internal = await request(app).post('/api/internal/tasks/x/start').set('Authorization', `Bearer ${token}`);
    expect(internal.status).toBe(404);
    const traversal = await request(app).get('/api/v1/tasks/..%2f..%2finternal').set('Authorization', `Bearer ${token}`);
    expect(traversal.status).toBe(400);
    expect(taskSeen.filter((s) => s.url.includes('internal'))).toHaveLength(0);
  });

  it('strips a client-supplied internal token header', async () => {
    await request(app).get('/api/v1/tasks').set('Authorization', `Bearer ${token}`).set('x-internal-token', 'spoofed');
    expect(taskSeen[0]!.headers['x-internal-token']).toBeUndefined();
  });
});

describe('edge authentication', () => {
  it('rejects protected routes without a valid token before reaching upstreams', async () => {
    expect((await request(app).get('/api/v1/tasks')).status).toBe(401);
    expect((await request(app).get('/api/v1/workers').set('Authorization', 'Bearer garbage')).status).toBe(401);
    expect(taskSeen).toHaveLength(0);
  });

  it('lets public auth endpoints through', async () => {
    expect((await request(app).post('/api/v1/auth/refresh')).status).toBe(200);
  });
});

describe('protection', () => {
  it('rejects oversized bodies by Content-Length', async () => {
    const res = await request(app).post('/api/v1/tasks').set('Authorization', `Bearer ${token}`).send({ data: 'x'.repeat(5000) });
    expect(res.status).toBe(413);
  });

  it('rate-limits repeated failed credential attempts but not successful ones', async () => {
    const failed: number[] = [];
    for (let i = 0; i < 5; i += 1) failed.push((await request(app).post('/api/v1/auth/login').send({})).status);
    expect(failed).toEqual([401, 401, 401, 429, 429]);

    // Successful registrations are not counted toward the credential limit.
    await redis.flushdb();
    const ok: number[] = [];
    for (let i = 0; i < 5; i += 1) ok.push((await request(app).post('/api/v1/auth/register').send({})).status);
    expect(ok.every((s) => s === 200)).toBe(true);
  });

  it('sets security headers and restricts CORS to configured origins', async () => {
    const ok = await request(app).options('/api/v1/tasks').set('Origin', 'http://localhost:3000').set('Access-Control-Request-Method', 'GET');
    expect(ok.headers['access-control-allow-origin']).toBe('http://localhost:3000');
    expect(ok.headers['access-control-allow-credentials']).toBe('true');
    const evil = await request(app).options('/api/v1/tasks').set('Origin', 'https://evil.example').set('Access-Control-Request-Method', 'GET');
    expect(evil.headers['access-control-allow-origin']).toBeUndefined();
    const res = await request(app).get('/api/v1/tasks').set('Authorization', `Bearer ${token}`);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toContain("frame-ancestors 'none'");
  });

  it('returns 504 when an upstream is too slow', async () => {
    const slowSeen: Seen[] = [];
    const slow = upstream('slow', slowSeen, 3000);
    const slowUrl = await listen(slow);
    const { createGateway } = await import('../src/app');
    const { env } = await import('../src/config');
    const gw = createGateway({ env: { ...env, TASK_SERVICE_URL: slowUrl }, logger: createLogger({ service: 'gw', level: 'silent' }), redis });
    const res = await request(gw).get('/api/v1/tasks').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(504);
    expect(res.body.error.code).toBe('UPSTREAM_TIMEOUT');
    slow.close();
  });

  it('returns 502 when an upstream is down', async () => {
    const { createGateway } = await import('../src/app');
    const { env } = await import('../src/config');
    const gw = createGateway({ env: { ...env, TASK_SERVICE_URL: 'http://127.0.0.1:9' }, logger: createLogger({ service: 'gw', level: 'silent' }), redis });
    const res = await request(gw).get('/api/v1/queues').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('UPSTREAM_UNAVAILABLE');
  });
});

describe('operational endpoints', () => {
  it('serves health, readiness with upstream checks, metrics and API latency', async () => {
    expect((await request(app).get('/health')).status).toBe(200);
    const ready = await request(app).get('/ready');
    expect(ready.body.checks).toMatchObject({ redis: { status: 'ok' }, authService: { status: 'ok' }, taskService: { status: 'ok' } });
    const metrics = await request(app).get('/metrics');
    expect(metrics.text).toContain('taskflow_http_requests_total');
    expect(metrics.text).not.toMatch(/route="[^"]*[0-9a-f]{8}-[0-9a-f]{4}/);
    const latency = await request(app).get('/api/v1/metrics/api-latency?range=15m').set('Authorization', `Bearer ${token}`);
    expect(latency.status).toBe(200);
    expect(latency.body.points.reduce((a: number, p: { requests: number }) => a + p.requests, 0)).toBeGreaterThan(0);
  });

  it('normalises IDs in route labels', () => {
    expect(routeGroup('/api/v1/tasks/1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed/result/download')).toBe('/api/v1/tasks/:id/result/download');
  });
});
