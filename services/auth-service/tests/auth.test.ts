import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createLogger, JWT_AUDIENCE, JWT_ISSUER, verifyAccessToken } from '@taskflow/shared-utils';
import { env } from '../src/config';
import { prisma } from '../src/db';
import { createApp } from '../src/app';
import { createAuthMetrics } from '../src/metrics';

const app = createApp({ env, logger: createLogger({ service: 'auth-test', level: 'silent' }), metrics: createAuthMetrics() });
const password = 'correct-horse-42';

function refreshCookieFrom(res: request.Response): string {
  const cookies = ([] as string[]).concat(res.headers['set-cookie'] ?? []);
  const cookie = cookies.find((c) => c.startsWith('tf_refresh='));
  if (!cookie) throw new Error('refresh cookie missing');
  return cookie.split(';')[0]!;
}

async function register(email = 'alice@example.test') {
  return request(app).post('/v1/auth/register').send({ email, password, displayName: 'Alice' });
}

beforeEach(async () => {
  await prisma.refreshToken.deleteMany();
  await prisma.user.deleteMany();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe('registration', () => {
  it('creates a user, returns an access token and sets an HttpOnly refresh cookie', async () => {
    const res = await register();
    expect(res.status).toBe(201);
    expect(res.body.user).toMatchObject({ email: 'alice@example.test', displayName: 'Alice', role: 'USER' });
    expect(res.body.user).not.toHaveProperty('passwordHash');
    const claims = verifyAccessToken(res.body.accessToken, env.JWT_ACCESS_SECRET);
    expect(claims.sub).toBe(res.body.user.id);

    const cookie = ([] as string[]).concat(res.headers['set-cookie'] ?? []).find((c) => c.startsWith('tf_refresh='))!;
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Strict/i);
    expect(cookie).toMatch(/Path=\/api\/v1\/auth/);
  });

  it('stores the password and refresh token only as hashes', async () => {
    const res = await register();
    const user = await prisma.user.findUniqueOrThrow({ where: { id: res.body.user.id } });
    expect(user.passwordHash).not.toContain(password);
    expect(user.passwordHash.startsWith('$2')).toBe(true);
    const raw = refreshCookieFrom(res).split('=')[1]!;
    const stored = await prisma.refreshToken.findMany({ where: { userId: user.id } });
    expect(stored).toHaveLength(1);
    expect(stored[0]!.tokenHash).not.toBe(raw);
    expect(stored[0]!.tokenHash).toHaveLength(64);
  });

  it('normalises email case and rejects duplicates', async () => {
    await register('Bob@Example.TEST');
    const dup = await register('bob@example.test');
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('EMAIL_TAKEN');
  });

  it('validates input', async () => {
    const res = await request(app).post('/v1/auth/register').send({ email: 'not-an-email', password: 'short', displayName: '' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
    const paths = (res.body.error.details as Array<{ path: string }>).map((d) => d.path);
    expect(paths).toEqual(expect.arrayContaining(['email', 'password', 'displayName']));
  });
});

describe('login', () => {
  it('authenticates with valid credentials', async () => {
    await register();
    const res = await request(app).post('/v1/auth/login').send({ email: 'alice@example.test', password });
    expect(res.status).toBe(200);
    expect(res.body.accessToken).toBeTypeOf('string');
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('rejects a wrong password and an unknown email with the same error', async () => {
    await register();
    const wrong = await request(app).post('/v1/auth/login').send({ email: 'alice@example.test', password: 'wrong-password-1' });
    const unknown = await request(app).post('/v1/auth/login').send({ email: 'nobody@example.test', password });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body.error.code).toBe('INVALID_CREDENTIALS');
    expect(unknown.body.error).toMatchObject({ code: wrong.body.error.code, message: wrong.body.error.message });
  });
});

describe('access tokens', () => {
  it('rejects requests without a token', async () => {
    const res = await request(app).get('/v1/users/me');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHENTICATED');
  });

  it('rejects an expired token with TOKEN_EXPIRED', async () => {
    const reg = await register();
    const expired = jwt.sign({ email: 'alice@example.test', role: 'USER', type: 'access' }, env.JWT_ACCESS_SECRET, {
      subject: reg.body.user.id,
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
      expiresIn: -10,
    });
    const res = await request(app).get('/v1/users/me').set('Authorization', `Bearer ${expired}`);
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('TOKEN_EXPIRED');
  });

  it('rejects a token signed with another secret or algorithm', async () => {
    const forged = jwt.sign({ role: 'ADMIN', type: 'access' }, 'some-other-secret-that-is-long-enough', {
      subject: '00000000-0000-0000-0000-000000000000',
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
    });
    const none = jwt.sign({ role: 'ADMIN', type: 'access' }, '', { algorithm: 'none', subject: 'x' });
    for (const token of [forged, none]) {
      const res = await request(app).get('/v1/users/me').set('Authorization', `Bearer ${token}`);
      expect(res.status).toBe(401);
    }
  });

  it('returns the profile for a valid token', async () => {
    const reg = await register();
    const res = await request(app).get('/v1/users/me').set('Authorization', `Bearer ${reg.body.accessToken}`);
    expect(res.status).toBe(200);
    expect(res.body.email).toBe('alice@example.test');
  });
});

describe('refresh token rotation', () => {
  it('rotates the refresh token and detects replay of the old one', async () => {
    const reg = await register();
    const first = refreshCookieFrom(reg);

    const rotated = await request(app).post('/v1/auth/refresh').set('Cookie', first);
    expect(rotated.status).toBe(200);
    const second = refreshCookieFrom(rotated);
    expect(second).not.toBe(first);

    const replay = await request(app).post('/v1/auth/refresh').set('Cookie', first);
    expect(replay.status).toBe(401);
    expect(replay.body.error.code).toBe('REFRESH_TOKEN_REUSED');

    // The replay revoked the whole family, including the legitimately rotated token.
    const afterReplay = await request(app).post('/v1/auth/refresh').set('Cookie', second);
    expect(afterReplay.status).toBe(401);
  });

  it('allows only one of two concurrent refreshes with the same token', async () => {
    const reg = await register();
    const cookie = refreshCookieFrom(reg);
    const results = await Promise.all([
      request(app).post('/v1/auth/refresh').set('Cookie', cookie),
      request(app).post('/v1/auth/refresh').set('Cookie', cookie),
    ]);
    const ok = results.filter((r) => r.status === 200);
    expect(ok.length).toBeLessThanOrEqual(1);
  });

  it('revokes the session on logout', async () => {
    const reg = await register();
    const cookie = refreshCookieFrom(reg);
    const out = await request(app).post('/v1/auth/logout').set('Cookie', cookie);
    expect(out.status).toBe(204);
    const res = await request(app).post('/v1/auth/refresh').set('Cookie', cookie);
    expect(res.status).toBe(401);
  });

  it('revokes every session when the password changes', async () => {
    const reg = await register();
    const otherDevice = await request(app).post('/v1/auth/login').send({ email: 'alice@example.test', password });
    const otherCookie = refreshCookieFrom(otherDevice);
    const change = await request(app)
      .post('/v1/users/me/password')
      .set('Authorization', `Bearer ${reg.body.accessToken}`)
      .send({ currentPassword: password, newPassword: 'new-password-99' });
    expect(change.status).toBe(200);
    const res = await request(app).post('/v1/auth/refresh').set('Cookie', otherCookie);
    expect(res.status).toBe(401);
  });
});

describe('role-based authorization', () => {
  it('forbids non-admins from listing users and allows admins', async () => {
    const reg = await register();
    const denied = await request(app).get('/v1/users').set('Authorization', `Bearer ${reg.body.accessToken}`);
    expect(denied.status).toBe(403);

    await prisma.user.update({ where: { id: reg.body.user.id }, data: { role: 'ADMIN' } });
    const login = await request(app).post('/v1/auth/login').send({ email: 'alice@example.test', password });
    const allowed = await request(app).get('/v1/users').set('Authorization', `Bearer ${login.body.accessToken}`);
    expect(allowed.status).toBe(200);
    expect(allowed.body.data[0]).not.toHaveProperty('passwordHash');
  });
});

describe('operational endpoints', () => {
  it('serves health, readiness and metrics', async () => {
    expect((await request(app).get('/health')).status).toBe(200);
    const ready = await request(app).get('/ready');
    expect(ready.status).toBe(200);
    expect(ready.body.checks.database.status).toBe('ok');
    const metrics = await request(app).get('/metrics');
    expect(metrics.status).toBe(200);
    expect(metrics.text).toContain('taskflow_http_request_duration_seconds');
  });
});
