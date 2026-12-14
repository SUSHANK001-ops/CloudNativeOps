# task-service

Owns the task lifecycle. Internal port `4002`. It runs four things in one process:

1. **Public API** (`/v1/tasks`, `/v1/queues`, `/v1/workers`, `/v1/metrics`), behind the gateway. It verifies the JWT again and enforces ownership.
2. **Internal lifecycle API** (`/internal/tasks/:id/{start,progress,complete,fail}`) for workers, guarded by `X-Internal-Token`. It is never routed by the gateway.
3. **Outbox relay**: publishes `outbox_events` to BullMQ with deterministic job IDs (ADR 0007).
4. **Reconciler and queue sampler**: repairs DB/queue drift under an advisory lock, and samples queue depth into Redis every 15 s.

Every replica runs the relay (`SKIP LOCKED` makes this safe). The reconciler runs on one replica at a time. Set `BACKGROUND_JOBS_ENABLED=false` to run an API-only replica.

## Public endpoints

| Method | Path | Notes |
|---|---|---|
| POST | `/v1/tasks` | `Idempotency-Key` header supported |
| GET | `/v1/tasks` | `page, pageSize, status (csv), type, queue, q, sortBy, sortOrder, scope` |
| GET | `/v1/tasks/stats`, `/v1/tasks/events/recent` | `scope=all` requires ADMIN |
| GET | `/v1/tasks/:id`, `/attempts`, `/events`, `/result`, `/result/download` | owner or ADMIN, otherwise 404 |
| POST | `/v1/tasks/:id/cancel` | PENDING only |
| POST | `/v1/tasks/:id/retry` | FAILED only |
| GET | `/v1/queues`, `/v1/workers` | |
| GET | `/v1/metrics/{throughput,durations,durations-by-type,queue-depth,worker-activity}?range=15m|1h|6h|24h` | |

## Configuration

| Variable | Default |
|---|---|
| `DATABASE_URL`, `REDIS_URL`, `JWT_ACCESS_SECRET`, `INTERNAL_SERVICE_TOKEN` | required |
| `TASK_MAX_ATTEMPTS` | `3` |
| `RETRY_BACKOFF_BASE_MS` | `2000` (exponential) |
| `ALLOW_FAULT_INJECTION` | `false` (Compose sets `true` locally) |
| `OUTBOX_POLL_INTERVAL_MS` | `500` |
| `RECONCILE_INTERVAL_MS` | `30000` |
| `HEARTBEAT_STALE_MS` | `120000` |
| `PENDING_RECONCILE_AFTER_MS` | `60000` |
| `QUEUE_SAMPLE_INTERVAL_MS` | `15000` |
| `JSON_BODY_LIMIT` / `INTERNAL_BODY_LIMIT` | `3mb` / `16mb` |

## Tests

```bash
npm run test:infra:up
npm test -w @taskflow/task-service
```

`tests/tasks.test.ts` covers creation, the outbox, idempotency (including concurrent submissions), ownership, filtering, cancellation, retry and the lifecycle state machine. `tests/operations.test.ts` covers the reconciler and the operational endpoints.
