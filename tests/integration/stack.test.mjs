// Black-box integration tests against the running Compose stack, through the
// public gateway only. Run: npm run test:stack   (stack must be up)
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { BASE_URL, Session, compose } from '../lib/client.mjs';

const SERVICES = [
  ['api-gateway', 8080],
  ['auth-service', 4001],
  ['task-service', 4002],
  ['worker-service', 4003],
];

/** Calls an internal endpoint from inside the service's own container. */
function internalGet(service, port, path) {
  const script = `fetch('http://127.0.0.1:${port}${path}').then(async r=>{process.stdout.write(JSON.stringify({s:r.status,b:await r.text()}))})`;
  return JSON.parse(compose('exec', '-T', service, 'node', '-e', script));
}

describe('infrastructure readiness', () => {
  for (const [service, port] of SERVICES) {
    it(`${service} serves /health, /ready and /metrics`, () => {
      assert.equal(internalGet(service, port, '/health').s, 200);
      const ready = internalGet(service, port, '/ready');
      assert.equal(ready.s, 200, ready.b);
      const metrics = internalGet(service, port, '/metrics');
      assert.equal(metrics.s, 200);
      assert.match(metrics.b, /taskflow_process_cpu_seconds_total/);
    });
  }

  it('reports every Compose service healthy', () => {
    const ps = compose('ps', '--format', 'json')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
    for (const name of ['postgres', 'redis', 'auth-service', 'task-service', 'worker-service', 'api-gateway', 'frontend']) {
      const containers = ps.filter((c) => c.Service === name);
      assert.ok(containers.length > 0, `${name} is not running`);
      for (const c of containers) assert.equal(c.Health, 'healthy', `${c.Name} is ${c.Health || c.State}`);
    }
  });

  it('does not publish PostgreSQL, Redis or internal services on the host', () => {
    const ps = compose('ps', '--format', 'json').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
    for (const c of ps) {
      const published = (c.Publishers ?? []).filter((p) => p.PublishedPort > 0);
      if (['api-gateway', 'frontend'].includes(c.Service)) {
        for (const p of published) assert.equal(p.URL, '127.0.0.1', `${c.Service} must bind to loopback`);
      } else {
        assert.equal(published.length, 0, `${c.Service} publishes ${JSON.stringify(published)}`);
      }
    }
  });
});

describe('authentication through the gateway', () => {
  it('rejects unauthenticated access and invalid credentials', async () => {
    const anon = new Session();
    assert.equal((await anon.request('GET', '/tasks')).status, 401);
    assert.equal((await anon.request('GET', '/workers')).status, 401);
    const bad = await anon.request('POST', '/auth/login', { body: { email: 'nobody@example.test', password: 'wrong-password-1' } });
    assert.equal(bad.status, 401);
    assert.equal(bad.body.error.code, 'INVALID_CREDENTIALS');
    assert.ok(bad.headers.get('x-request-id'));
  });

  it('rotates the refresh cookie and detects replay', async () => {
    const s = new Session();
    await s.register('rotate');
    const first = s.cookie;
    const r1 = await s.request('POST', '/auth/refresh');
    assert.equal(r1.status, 200);
    assert.notEqual(s.cookie, first);
    const replay = new Session();
    replay.cookie = first;
    const r2 = await replay.request('POST', '/auth/refresh');
    assert.equal(r2.status, 401);
    assert.equal(r2.body.error.code, 'REFRESH_TOKEN_REUSED');
  });

  it('never exposes the internal worker API', async () => {
    const s = new Session();
    await s.register('internal');
    const res = await s.request('POST', '/../internal/tasks/x/start', { body: {} });
    assert.ok([400, 404].includes(res.status));
  });
});

describe('task management', () => {
  const alice = new Session();
  const bob = new Session();
  before(async () => {
    await alice.register('alice');
    await bob.register('bob');
  });

  it('isolates tasks between users', async () => {
    const task = await alice.submit({ type: 'DATA_COMPRESSION', input: { content: 'private data' } });
    assert.equal((await bob.request('GET', `/tasks/${task.id}`)).status, 404);
    assert.equal((await bob.request('GET', `/tasks/${task.id}/result/download`)).status, 404);
    assert.equal((await bob.request('POST', `/tasks/${task.id}/cancel`)).status, 404);
    const list = await bob.request('GET', '/tasks');
    assert.ok(!list.body.data.some((t) => t.id === task.id));
  });

  it('validates input', async () => {
    const res = await alice.request('POST', '/tasks', { body: { type: 'CPU_BENCHMARK', input: { algorithm: 'matrix-multiply', size: 100000 } } });
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'VALIDATION_FAILED');
  });

  it('fails malformed CSV permanently without retries', async () => {
    const task = await alice.submit({ type: 'CSV_PROCESSING', input: { csv: 'a,b\n1,"broken\n2,3' } });
    const done = await alice.waitFor(task.id);
    assert.equal(done.status, 'FAILED');
    assert.equal(done.errorCode, 'MALFORMED_CSV');
    assert.equal(done.attemptCount, 1);
  });

  it('retries transient failures automatically with backoff, then succeeds', async () => {
    const task = await alice.submit({ type: 'CPU_BENCHMARK', input: { algorithm: 'prime-sieve', size: 10000, failFirstAttempts: 2 } });
    const done = await alice.waitFor(task.id, ['COMPLETED', 'FAILED'], 60_000);
    assert.equal(done.status, 'COMPLETED');
    assert.equal(done.attemptCount, 3);
    const events = (await alice.request('GET', `/tasks/${task.id}/events`)).body.data.map((e) => e.type);
    assert.equal(events.filter((t) => t === 'RETRY_SCHEDULED').length, 2);
  });

  it('lets a user retry a task that exhausted its attempts', async () => {
    const task = await alice.submit({ type: 'CPU_BENCHMARK', input: { algorithm: 'prime-sieve', size: 10000, failFirstAttempts: 3 } });
    const failed = await alice.waitFor(task.id, ['FAILED'], 60_000);
    assert.equal(failed.attemptCount, 3);
    const retry = await alice.request('POST', `/tasks/${task.id}/retry`);
    assert.equal(retry.status, 202);
    const done = await alice.waitFor(task.id, ['COMPLETED', 'FAILED'], 60_000);
    assert.equal(done.status, 'COMPLETED');
    assert.equal(done.attemptCount, 4);
  });

  it('cancels a pending task so that no worker runs it', async () => {
    // Fill the compute queue so the target stays pending long enough to cancel.
    const blockers = await Promise.all(
      Array.from({ length: 6 }, () => alice.submit({ type: 'CPU_BENCHMARK', input: { algorithm: 'sha256-chain', size: 1500000, iterations: 1 } })),
    );
    const target = await alice.submit({ type: 'CPU_BENCHMARK', input: { algorithm: 'prime-sieve', size: 1000 } });
    const res = await alice.request('POST', `/tasks/${target.id}/cancel`);
    if (res.status === 200) {
      assert.equal(res.body.status, 'CANCELLED');
      await new Promise((r) => setTimeout(r, 3000));
      const after = await alice.request('GET', `/tasks/${target.id}`);
      assert.equal(after.body.status, 'CANCELLED');
      assert.equal(after.body.attemptCount, 0);
    } else {
      // The worker picked it up first; the API must refuse with a transition error.
      assert.equal(res.status, 409);
      assert.equal(res.body.error.code, 'INVALID_TRANSITION');
    }
    await Promise.all(blockers.map((b) => alice.waitFor(b.id)));
  });

  it('serves operational views built from real data', async () => {
    const [queues, workers, throughput, stats] = await Promise.all([
      alice.request('GET', '/queues'),
      alice.request('GET', '/workers'),
      alice.request('GET', '/metrics/throughput?range=15m'),
      alice.request('GET', '/tasks/stats'),
    ]);
    assert.equal(queues.status, 200);
    assert.deepEqual(queues.body.data.map((q) => q.name).sort(), ['compute', 'standard']);
    assert.ok(workers.body.data.some((w) => w.status === 'idle' || w.status === 'busy'));
    assert.ok(throughput.body.points.reduce((a, p) => a + p.succeeded, 0) > 0);
    assert.ok(stats.body.byStatus.COMPLETED >= 1);
  });
});

after(() => console.log(`stack tests ran against ${BASE_URL}`));
