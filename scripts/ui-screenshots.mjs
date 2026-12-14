#!/usr/bin/env node
// Captures screenshots of the running UI with headless Chrome over the
// DevTools protocol (no npm dependencies). Used to verify layout at desktop and
// mobile widths, and both themes.
//   node scripts/ui-screenshots.mjs [outDir]
// Env: TASKFLOW_UI (default http://localhost:3000), CHROME_PATH, UI_EMAIL, UI_PASSWORD
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const UI = process.env.TASKFLOW_UI ?? 'http://localhost:3000';
const OUT = path.resolve(process.argv[2] ?? 'docs/screenshots');
const CHROME =
  process.env.CHROME_PATH ??
  ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(
    (p) => existsSync(p),
  );
if (!CHROME) throw new Error('Chrome not found; set CHROME_PATH');
mkdirSync(OUT, { recursive: true });

const port = 9300 + Math.floor(Math.random() * 500);
const profile = path.join(os.tmpdir(), `tf-chrome-${port}`);
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let target;
for (let i = 0; i < 50 && !target; i += 1) {
  try {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    target = list.find((t) => t.type === 'page');
  } catch {
    await sleep(200);
  }
}
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let seq = 0;
const pending = new Map();
ws.addEventListener('message', (e) => {
  const msg = JSON.parse(e.data);
  if (msg.id && pending.has(msg.id)) {
    pending.get(msg.id)(msg);
    pending.delete(msg.id);
  }
});
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
    ws.send(JSON.stringify({ id, method, params }));
  });
const evaluate = async (expression) => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result.value;

async function viewport(width, height, mobile) {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
}
async function go(url, settleMs = 2500) {
  await send('Page.navigate', { url });
  await sleep(settleMs);
}
async function shot(name, fullPage = true) {
  const metrics = await send('Page.getLayoutMetrics');
  const height = fullPage ? Math.min(Math.ceil(metrics.cssContentSize.height), 4000) : undefined;
  const { data } = await send('Page.captureScreenshot', {
    format: 'png',
    captureBeyondViewport: fullPage,
    ...(height ? { clip: { x: 0, y: 0, width: metrics.cssLayoutViewport.clientWidth, height, scale: 1 } } : {}),
  });
  writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(data, 'base64'));
  console.log(`  ${name}.png`);
}

await send('Page.enable');
await send('Runtime.enable');
await viewport(1440, 900, false);

// Sign in (registers the account on first run).
const email = process.env.UI_EMAIL ?? `ui-review-${Date.now()}@example.test`;
const password = process.env.UI_PASSWORD ?? 'ui-review-password-1';
await go(`${UI}/login`);
await shot('01-login-desktop', false);
const signIn = async (path, fields) => {
  await go(`${UI}${path}`, 1500);
  await evaluate(`(() => {
    const set = (id, v) => { const el = document.getElementById(id); const s = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; s.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); };
    ${Object.entries(fields).map(([k, v]) => `set(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join('\n')}
    document.querySelector('form button[type=submit]').click();
  })()`);
  await sleep(2500);
  return evaluate('location.pathname');
};
let where = await signIn('/login', { email, password });
if (where === '/login') where = await signIn('/register', { displayName: 'UI Review', email, password, confirm: password });
if (where === '/login' || where === '/register') throw new Error('could not sign in');

// Make sure the review account has real data: submit one task of each type and wait.
await evaluate(`(async () => {
  const a = await (await fetch('/api/v1/auth/refresh', { method: 'POST' })).json();
  const h = { authorization: 'Bearer ' + a.accessToken, 'content-type': 'application/json' };
  const existing = await (await fetch('/api/v1/tasks?pageSize=1', { headers: h })).json();
  if (existing.pagination.total > 0) return;
  const csv = 'order_id,region,amount,shipped\\n' + Array.from({ length: 200 }, (_, i) => [i + 1, ['emea','apac','amer'][i % 3], i % 17 === 0 ? '' : (i * 3.7).toFixed(2), i % 4 !== 0].join(',')).join('\\n');
  const bodies = [
    { type: 'CSV_PROCESSING', name: 'orders-q3.csv', input: { csv, schema: [{ name: 'order_id', type: 'integer', required: true }, { name: 'amount', type: 'number', required: true }] } },
    { type: 'PDF_REPORT', name: 'regional-summary', input: { title: 'Regional summary', description: 'Orders by region', columns: ['Region', 'Orders', 'Revenue'], rows: [['emea', 67, 24120.5], ['apac', 67, 24368.2], ['amer', 66, 24050.1]], summary: [{ label: 'Total orders', value: '200' }] } },
    { type: 'DATA_COMPRESSION', name: 'event-log', input: { content: JSON.stringify(Array.from({ length: 2000 }, (_, i) => ({ i, level: 'info', msg: 'request served' }))), contentType: 'application/json', level: 9 } },
    { type: 'CPU_BENCHMARK', name: 'sieve-2m', input: { algorithm: 'prime-sieve', size: 2000000, iterations: 3 } },
    { type: 'CPU_BENCHMARK', name: 'flaky-benchmark', input: { algorithm: 'matrix-multiply', size: 120, failFirstAttempts: 1 } },
    { type: 'CSV_PROCESSING', name: 'broken-upload.csv', input: { csv: 'a,b\\n1,"unterminated\\n2,3' } },
  ];
  for (const b of bodies) await fetch('/api/v1/tasks', { method: 'POST', headers: { ...h, 'idempotency-key': 'ui-review-' + b.name }, body: JSON.stringify(b) });
})()`);
await sleep(15000);

const pages = [
  ['02-overview', '/'],
  ['03-tasks', '/tasks'],
  ['05-queues', '/queues'],
  ['06-workers', '/workers'],
  ['07-metrics', '/metrics'],
  ['08-settings', '/settings'],
];
for (const theme of ['dark', 'light']) {
  await evaluate(`localStorage.setItem('taskflow.theme', '${theme}')`);
  for (const [name, route] of pages) {
    await go(`${UI}${route}`, 3500);
    await shot(`${name}-${theme}-desktop`);
  }
  // A completed task detail page, if one exists.
  const taskId = await evaluate(`fetch('/api/v1/auth/refresh',{method:'POST'}).then(r=>r.json()).then(a=>fetch('/api/v1/tasks?pageSize=1&status=COMPLETED&type=CSV_PROCESSING',{headers:{authorization:'Bearer '+a.accessToken}})).then(r=>r.json()).then(j=>j.data[0]?.id ?? null)`);
  if (taskId) {
    await go(`${UI}/tasks/${taskId}`, 3500);
    await shot(`04-task-detail-${theme}-desktop`);
    // Result tab
    await evaluate(`[...document.querySelectorAll('[role=tab]')].find(t => t.textContent.startsWith('Result'))?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))`);
    await sleep(1500);
    await shot(`04-task-result-${theme}-desktop`);
  }
}

await evaluate(`localStorage.setItem('taskflow.theme', 'dark')`);
await viewport(390, 844, true);
for (const [name, route] of [['02-overview', '/'], ['03-tasks', '/tasks'], ['06-workers', '/workers']]) {
  await go(`${UI}${route}`, 3500);
  await shot(`${name}-dark-mobile`);
}
await viewport(820, 1180, false);
await go(`${UI}/`, 3500);
await shot('02-overview-dark-tablet');

ws.close();
chrome.kill();
console.log(`Screenshots written to ${OUT}`);
