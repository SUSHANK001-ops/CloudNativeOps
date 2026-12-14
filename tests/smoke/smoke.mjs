#!/usr/bin/env node
// End-to-end smoke test against the running Docker Compose stack.
//   1. register   2. authenticate   3. submit real jobs   4. poll to completion
//   5. fetch the result   6. validate it   7. verify persistence in PostgreSQL
// Exit code 0 only if every step passes.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { BASE_URL, Session, psqlTasks } from '../lib/client.mjs';

const steps = [];
async function step(name, fn) {
  const started = Date.now();
  try {
    const value = await fn();
    steps.push({ name, ok: true, ms: Date.now() - started });
    console.log(`  ok   ${name} (${Date.now() - started} ms)`);
    return value;
  } catch (err) {
    steps.push({ name, ok: false, ms: Date.now() - started });
    console.log(`  FAIL ${name}\n       ${err.stack ?? err}`);
    throw err;
  }
}

console.log(`TaskFlow smoke test against ${BASE_URL}`);
const s = new Session();
let exit = 0;
try {
  await step('gateway is ready', async () => {
    const res = await fetch(`${BASE_URL}/ready`);
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
  });

  const creds = await step('register a test user', () => s.register('smoke'));

  await step('authenticate with the new credentials', async () => {
    s.accessToken = null;
    const auth = await s.login(creds.email, creds.password);
    assert.equal(auth.user.email, creds.email);
    const me = await s.request('GET', '/users/me');
    assert.equal(me.status, 200);
    assert.equal(me.body.id, creds.user.id);
  });

  const csv = ['id,region,amount,shipped', '1,emea,120.50,true', '2,apac,,false', '3,emea,99.5,true', '4,amer,300,true'].join('\n');
  const csvTask = await step('submit a CSV processing job', () =>
    s.submit({ type: 'CSV_PROCESSING', name: 'smoke-csv', input: { csv, schema: [{ name: 'id', type: 'integer', required: true }, { name: 'amount', type: 'number' }] } }),
  );
  const content = JSON.stringify(Array.from({ length: 300 }, (_, i) => ({ i, msg: 'smoke test payload' })));
  const gzTask = await step('submit a data compression job', () =>
    s.submit({ type: 'DATA_COMPRESSION', name: 'smoke-gzip', input: { content, contentType: 'application/json', level: 9 } }),
  );
  const pdfTask = await step('submit a PDF report job', () =>
    s.submit({ type: 'PDF_REPORT', name: 'smoke-pdf', input: { title: 'Smoke Report', columns: ['Region', 'Jobs'], rows: [['emea', 12], ['apac', 7]], summary: [{ label: 'Total', value: '19' }] } }),
  );
  const benchTask = await step('submit a CPU benchmark job', () =>
    s.submit({ type: 'CPU_BENCHMARK', name: 'smoke-bench', input: { algorithm: 'prime-sieve', size: 100000, iterations: 2 } }),
  );

  const done = await step('poll until all jobs complete', async () => {
    const results = await Promise.all([csvTask, gzTask, pdfTask, benchTask].map((t) => s.waitFor(t.id)));
    for (const t of results) assert.equal(t.status, 'COMPLETED', `${t.type} ended ${t.status}: ${t.errorMessage}`);
    return results;
  });

  await step('retrieve and validate the CSV report', async () => {
    const r = await s.request('GET', `/tasks/${csvTask.id}/result`);
    assert.equal(r.status, 200);
    assert.equal(r.body.summary.rowCount, 4);
    assert.equal(r.body.summary.missingCells, 1);
    const amount = r.body.summary.columns.find((c) => c.name === 'amount');
    assert.deepEqual([amount.numeric.min, amount.numeric.max], [99.5, 300]);
    assert.equal(r.body.summary.schemaValidation.valid, true);
  });

  await step('download and validate the gzip artifact', async () => {
    const res = await s.request('GET', `/tasks/${gzTask.id}/result/download`, { raw: true, headers: { accept: '*/*' } });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'application/gzip');
    const bytes = Buffer.from(await res.arrayBuffer());
    assert.equal(gunzipSync(bytes).toString('utf8'), content);
  });

  await step('download and validate the PDF artifact', async () => {
    const res = await s.request('GET', `/tasks/${pdfTask.id}/result/download`, { raw: true, headers: { accept: '*/*' } });
    assert.equal(res.headers.get('content-type'), 'application/pdf');
    const bytes = Buffer.from(await res.arrayBuffer());
    assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
    const meta = await s.request('GET', `/tasks/${pdfTask.id}/result`);
    assert.equal(meta.body.artifact.sha256, createHash('sha256').update(bytes).digest('hex'));
  });

  await step('validate the benchmark result', async () => {
    const r = await s.request('GET', `/tasks/${benchTask.id}/result`);
    assert.deepEqual(r.body.summary.result, { primesFound: 9592, largestPrime: 99991 });
  });

  await step('verify persistence in PostgreSQL', async () => {
    const ids = done.map((t) => `'${t.id}'`).join(',');
    const rows = psqlTasks(
      `SELECT t.id, t.status, (SELECT count(*) FROM task_attempts a WHERE a.task_id = t.id AND a.status = 'SUCCEEDED'), (SELECT count(*) FROM task_results r WHERE r.task_id = t.id), (SELECT count(*) FROM outbox_events o WHERE o.aggregate_id = t.id AND o.published_at IS NOT NULL) FROM tasks t WHERE t.id IN (${ids}) ORDER BY t.id`,
    )
      .split('\n')
      .map((l) => l.split('|'));
    assert.equal(rows.length, 4);
    for (const [id, status, succeeded, results, published] of rows) {
      assert.equal(status, 'COMPLETED', id);
      assert.equal(succeeded, '1', `${id} succeeded attempts`);
      assert.equal(results, '1', `${id} results`);
      assert.equal(published, '1', `${id} published outbox events`);
    }
  });

  await step('idempotent resubmission returns the same task', async () => {
    const key = `smoke-idem-${Date.now()}`;
    const body = { type: 'DATA_COMPRESSION', input: { content: 'idempotency' } };
    const a = await s.request('POST', '/tasks', { body, headers: { 'idempotency-key': key } });
    const b = await s.request('POST', '/tasks', { body, headers: { 'idempotency-key': key } });
    assert.equal(a.status, 201);
    assert.equal(b.status, 200);
    assert.equal(b.body.id, a.body.id);
  });
} catch {
  exit = 1;
}

const passed = steps.filter((x) => x.ok).length;
console.log(`\n${passed}/${steps.length} steps passed${exit ? ' (stopped at first failure)' : ''}`);
process.exit(exit);
