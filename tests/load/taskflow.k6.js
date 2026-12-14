// k6 load test for TaskFlow. Bounded: at most 20 virtual users for 3.5 minutes.
// Run (k6 installed):  k6 run tests/load/taskflow.k6.js
// Or with Docker:      docker run --rm -i --network host grafana/k6 run - < tests/load/taskflow.k6.js
// Options: BASE_URL (default http://127.0.0.1:8080), PROFILE=smoke|load
//
// The gateway limits failed logins per IP. All VUs share one account created in
// setup(), and the default global limit (600 req/min/IP) may throttle the "load"
// profile. Raise RATE_LIMIT_MAX in .env for load runs.
import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter, Trend } from 'k6/metrics';

const BASE = __ENV.BASE_URL || 'http://127.0.0.1:8080';
const PROFILE = __ENV.PROFILE || 'smoke';

export const options = {
  scenarios:
    PROFILE === 'load'
      ? {
          submit: {
            executor: 'ramping-vus',
            startVUs: 0,
            stages: [
              { duration: '30s', target: 10 },
              { duration: '2m', target: 20 },
              { duration: '1m', target: 0 },
            ],
          },
        }
      : { submit: { executor: 'constant-vus', vus: 2, duration: '30s' } },
  thresholds: {
    http_req_failed: ['rate<0.02'],
    'http_req_duration{endpoint:create}': ['p(95)<500'],
    'http_req_duration{endpoint:list}': ['p(95)<400'],
    task_completion_ms: ['p(95)<30000'],
  },
};

const completion = new Trend('task_completion_ms', true);
const completed = new Counter('tasks_completed');
const failed = new Counter('tasks_failed');

export function setup() {
  const email = `k6-${Date.now()}@example.test`;
  const password = 'k6-load-test-1';
  const res = http.post(`${BASE}/api/v1/auth/register`, JSON.stringify({ email, password, displayName: 'k6' }), {
    headers: { 'Content-Type': 'application/json' },
  });
  check(res, { registered: (r) => r.status === 201 });
  return { email, password };
}

let token = null;
let tokenAt = 0;
function auth(data) {
  if (!token || Date.now() - tokenAt > 10 * 60_000) {
    const res = http.post(`${BASE}/api/v1/auth/login`, JSON.stringify(data), { headers: { 'Content-Type': 'application/json' }, tags: { endpoint: 'login' } });
    token = res.json('accessToken');
    tokenAt = Date.now();
  }
  return { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
}

const payloads = [
  () => ({ type: 'DATA_COMPRESSION', input: { content: 'lorem ipsum dolor sit amet '.repeat(2000), level: 6 } }),
  () => ({ type: 'CSV_PROCESSING', input: { csv: 'id,v\n' + Array.from({ length: 500 }, (_, i) => `${i},${i * 1.5}`).join('\n') } }),
  () => ({ type: 'CPU_BENCHMARK', input: { algorithm: 'prime-sieve', size: 500000, iterations: 1 } }),
];

export default function (data) {
  const headers = auth(data);
  const body = payloads[Math.floor(Math.random() * payloads.length)]();
  const key = `k6-${__VU}-${__ITER}-${Date.now()}`;
  const created = http.post(`${BASE}/api/v1/tasks`, JSON.stringify(body), { headers: { ...headers, 'Idempotency-Key': key }, tags: { endpoint: 'create' } });
  if (!check(created, { 'task accepted': (r) => r.status === 201 })) return;
  const id = created.json('id');
  const start = Date.now();

  // Poll with a bounded number of checks.
  for (let i = 0; i < 60; i += 1) {
    sleep(0.5);
    const res = http.get(`${BASE}/api/v1/tasks/${id}`, { headers, tags: { endpoint: 'get' } });
    const status = res.json('status');
    if (status === 'COMPLETED') {
      completion.add(Date.now() - start);
      completed.add(1);
      break;
    }
    if (status === 'FAILED' || status === 'CANCELLED') {
      failed.add(1);
      break;
    }
  }
  http.get(`${BASE}/api/v1/tasks?pageSize=25`, { headers, tags: { endpoint: 'list' } });
  sleep(1);
}
