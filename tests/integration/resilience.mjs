#!/usr/bin/env node
// Resilience checks that change the running stack. Run: npm run test:resilience
//   1. Scale to three workers and confirm they share the queues.
//   2. SIGKILL the worker running a job: the job must be reclaimed by another
//      replica (BullMQ stalled-job detection) and complete exactly once.
//   3. SIGTERM the worker running a job: it must drain (finish the job) and exit.
//   4. Restart task-service: queued and running work must still complete.
// The stack is left running with three workers.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { Session, compose, psqlTasks, sleep } from '../lib/client.mjs';

const results = [];
async function check(name, fn) {
  const t = Date.now();
  try {
    await fn();
    results.push(true);
    console.log(`  ok   ${name} (${Math.round((Date.now() - t) / 1000)} s)`);
  } catch (err) {
    results.push(false);
    console.log(`  FAIL ${name}\n       ${err.stack ?? err}`);
  }
}

const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
const workerContainers = () =>
  compose('ps', '-a', '--format', 'json', 'worker-service')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l));

/** Worker IDs default to `<container hostname>-<pid>`; Docker sets hostname to the short container ID. */
const containerOf = (workerId) => {
  const host = workerId.slice(0, workerId.lastIndexOf('-'));
  return workerContainers().find((c) => c.ID.startsWith(host));
};

async function waitUntilProcessing(taskId) {
  for (let i = 0; i < 120; i += 1) {
    const t = (await s.request('GET', `/tasks/${taskId}`)).body;
    if (t.status === 'PROCESSING' && t.workerId && t.progress > 0) return t;
    await sleep(250);
  }
  throw new Error(`task ${taskId} never started processing`);
}

async function waitForHealthyWorkers(n, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const healthy = workerContainers().filter((c) => c.State === 'running' && c.Health === 'healthy');
    const reporting = (await s.request('GET', '/workers')).body.data.filter((w) => w.status === 'idle' || w.status === 'busy');
    if (healthy.length >= n && reporting.length >= n) return;
    await sleep(2000);
  }
  throw new Error(`expected ${n} healthy reporting workers`);
}

const s = new Session();
await s.register('resilience');
// Long enough (several seconds) to interrupt mid-execution.
const longJob = (name) => ({ type: 'CPU_BENCHMARK', name, input: { algorithm: 'sha256-chain', size: 4000000, iterations: 3 } });

await check('scale worker-service to 3 replicas', async () => {
  compose('up', '-d', '--no-deps', '--scale', 'worker-service=3', 'worker-service');
  await waitForHealthyWorkers(3);
});

await check('three replicas share the load without duplicate execution', async () => {
  const tasks = await Promise.all(
    Array.from({ length: 18 }, (_, i) => s.submit({ type: 'CPU_BENCHMARK', name: `spread-${i}`, input: { algorithm: 'sha256-chain', size: 300000 + i } })),
  );
  const done = await Promise.all(tasks.map((t) => s.waitFor(t.id, ['COMPLETED', 'FAILED'], 120_000)));
  assert.ok(done.every((t) => t.status === 'COMPLETED' && t.attemptCount === 1), JSON.stringify(done.map((t) => [t.status, t.attemptCount])));
  const ids = tasks.map((t) => `'${t.id}'`).join(',');
  const distinct = Number(psqlTasks(`SELECT count(DISTINCT worker_id) FROM task_attempts WHERE task_id IN (${ids})`));
  assert.ok(distinct >= 2, `only ${distinct} distinct workers processed jobs`);
  assert.equal(psqlTasks(`SELECT count(*) FROM task_results WHERE task_id IN (${ids})`), '18');
  console.log(`       jobs were spread over ${distinct} workers`);
});

await check('a job survives SIGKILL of the worker running it', async () => {
  const task = await s.submit(longJob('sigkill'));
  const running = await waitUntilProcessing(task.id);
  const victim = containerOf(running.workerId);
  assert.ok(victim, `no container for ${running.workerId}`);
  docker('kill', '--signal', 'SIGKILL', victim.ID);

  // Lock expires (30 s) and a stalled check runs (30 s interval), then another replica takes over.
  const done = await s.waitFor(task.id, ['COMPLETED', 'FAILED'], 180_000);
  assert.equal(done.status, 'COMPLETED', done.errorMessage);
  assert.notEqual(done.workerId, running.workerId);
  const attempts = (await s.request('GET', `/tasks/${task.id}/attempts`)).body.data;
  assert.deepEqual(attempts.map((a) => a.status), ['ABANDONED', 'SUCCEEDED']);
  assert.equal(psqlTasks(`SELECT count(*) FROM task_results WHERE task_id = '${task.id}'`), '1');
  console.log(`       reclaimed by ${done.workerId} after ${Math.round((Date.parse(attempts[1].startedAt) - Date.parse(attempts[0].startedAt)) / 1000)} s`);
  compose('up', '-d', '--no-deps', '--scale', 'worker-service=3', 'worker-service');
  await waitForHealthyWorkers(3);
});

await check('a worker drains its job on SIGTERM before exiting', async () => {
  // Must finish well inside SHUTDOWN_TIMEOUT_MS (25 s) on one core.
  const task = await s.submit({ type: 'CPU_BENCHMARK', name: 'sigterm', input: { algorithm: 'sha256-chain', size: 1000000, iterations: 2 } });
  const running = await waitUntilProcessing(task.id);
  const victim = containerOf(running.workerId);
  assert.ok(victim, `no container for ${running.workerId}`);
  const stopStarted = Date.now();
  docker('stop', '--time', '40', victim.ID); // SIGTERM, then SIGKILL after 40 s
  const stopSeconds = Math.round((Date.now() - stopStarted) / 1000);
  const after = (await s.request('GET', `/tasks/${task.id}`)).body;
  assert.equal(after.status, 'COMPLETED', `task was ${after.status} when the worker exited`);
  assert.equal(after.workerId, running.workerId, 'the draining worker should have finished its own job');
  assert.equal(after.attemptCount, 1);
  const exit = docker('inspect', '--format', '{{.State.ExitCode}}', victim.ID);
  assert.equal(exit, '0', `worker exited with code ${exit}`);
  const logs = execFileSync('docker', ['logs', victim.ID], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  assert.match(logs, /"forced":false/, 'drain should complete without forcing');
  console.log(`       job finished during drain; container stopped in ${stopSeconds} s`);
  compose('up', '-d', '--no-deps', '--scale', 'worker-service=3', 'worker-service');
  await waitForHealthyWorkers(3);
});

await check('a job that outlives the drain window is aborted and re-run elsewhere', async () => {
  const task = await s.submit(longJob('drain-timeout'));
  const running = await waitUntilProcessing(task.id);
  const victim = containerOf(running.workerId);
  docker('stop', '--time', '40', victim.ID);
  const done = await s.waitFor(task.id, ['COMPLETED', 'FAILED'], 180_000);
  assert.equal(done.status, 'COMPLETED', done.errorMessage);
  const attempts = (await s.request('GET', `/tasks/${task.id}/attempts`)).body.data;
  assert.equal(attempts[0].errorCode, 'WORKER_SHUTDOWN');
  assert.equal(attempts.at(-1).status, 'SUCCEEDED');
  assert.notEqual(attempts.at(-1).workerId, running.workerId);
  assert.equal(psqlTasks(`SELECT count(*) FROM task_results WHERE task_id = '${task.id}'`), '1');
  compose('up', '-d', '--no-deps', '--scale', 'worker-service=3', 'worker-service');
  await waitForHealthyWorkers(3);
});

await check('work completes across a task-service restart', async () => {
  const tasks = await Promise.all(Array.from({ length: 6 }, (_, i) => s.submit({ type: 'DATA_COMPRESSION', name: `restart-${i}`, input: { content: 'x'.repeat(50000 + i) } })));
  compose('restart', 'task-service');
  const done = await Promise.all(tasks.map((t) => s.waitFor(t.id, ['COMPLETED', 'FAILED'], 120_000)));
  assert.ok(done.every((t) => t.status === 'COMPLETED'), JSON.stringify(done.map((t) => t.status)));
});

const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} resilience checks passed`);
process.exit(passed === results.length ? 0 : 1);
