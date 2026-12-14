# Test execution guide

| Layer | What it proves | Needs | Command |
|---|---|---|---|
| Static | Types and lint across all workspaces | `npm ci` | `npm run typecheck` · `npm run lint` |
| Unit / contract | State machine and input schemas | — | `npm test -w @taskflow/shared-types` |
| Service integration | Each service against real PostgreSQL / Redis | test infra | see below |
| Stack (black box) | The composed system through the public gateway | running stack | `npm run test:stack` |
| Smoke (end to end) | Register, then four real job types, results, DB rows | running stack | `npm run test:smoke` |
| Resilience | Scaling to 3, SIGKILL recovery, SIGTERM drain, task-service restart | running stack | `npm run test:resilience` |
| Load (bounded) | Latency and completion under concurrency | k6 or Docker | `k6 run tests/load/taskflow.k6.js` |

## Service integration tests

```bash
npm run test:infra:up         # PostgreSQL on 127.0.0.1:55433, Redis on 127.0.0.1:56380 (tmpfs, disposable)
npm test -w @taskflow/auth-service
npm test -w @taskflow/task-service
npm test -w @taskflow/worker-service
npm test -w @taskflow/api-gateway
npm run test:infra:down
```

The auth and task suites run `prisma migrate reset` against their test databases first, so they exercise the real migrations. Nothing touches the Compose stack's data.

| Suite | Covers |
|---|---|
| auth-service (`tests/auth.test.ts`) | Registration, hashing, duplicate email, validation; login and invalid credentials (no user enumeration); missing, expired, forged and `alg=none` tokens; rotation, replay detection, concurrent refresh, logout, password change revoking sessions; RBAC; health/ready/metrics |
| task-service (`tests/tasks.test.ts`, `operations.test.ts`) | Create (transactional outbox), relay exactly-once publish, queue routing, validation, 413; idempotency (replay, mismatch, 8 concurrent, per-user scope); ownership on every route, admin scope, filters/search/sort/pagination; cancel (removes job, worker skips), invalid transitions; internal token; full lifecycle with progress, artifact, download headers, duplicate complete; stale attempt fencing; automatic retry → failure → manual retry with superseded job; reconciler (Redis loss, worker lost, single runner); queue/worker/metrics endpoints |
| worker-service (`tests/processors.test.ts`, `runtime.test.ts`) | Real CSV profiling, schema validation, malformed input; gzip round trip; multi-page PDF; deterministic benchmarks, time limit, fault injection; BullMQ runtime: success, permanent failure, backoff retries, exhaustion, 3 workers / 24 jobs with no duplicates, duplicate delivery skip, heartbeats, graceful drain, recovery after a worker loses its Redis connection mid-job |
| api-gateway (`tests/gateway.test.ts`) | Rewrites, request-ID propagation, internal paths blocked, traversal rejected, header stripping, edge auth, body limit, credential limiter, CORS allow and deny, security headers, 504/502, readiness and metrics |

## Stack, smoke and resilience tests

```bash
npm run env:generate && docker compose build && docker compose up -d
npm run test:smoke
npm run test:stack
npm run test:resilience    # leaves 3 workers running; takes about 3-5 minutes (waits for lock expiry)
```

These scripts use only Node built-ins. They talk to `TASKFLOW_URL` (default `http://127.0.0.1:8080`), and use `docker compose exec` to reach internal endpoints and PostgreSQL.

## Load test

```bash
k6 run tests/load/taskflow.k6.js                  # smoke profile: 2 VUs, 30 s
k6 run -e PROFILE=load tests/load/taskflow.k6.js  # up to 20 VUs, 3.5 min
# without a local k6:
docker run --rm -i --network host grafana/k6 run - < tests/load/taskflow.k6.js
```

Thresholds: `http_req_failed < 2%`, create p95 < 500 ms, list p95 < 400 ms, task completion p95 < 30 s. The load profile can exceed the default per-IP limit of 600 requests/min, so raise `RATE_LIMIT_MAX` for that run.
