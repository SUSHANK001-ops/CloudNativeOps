# worker-service

Stateless BullMQ consumers. The service has no public port. Port `4003` serves `/health`, `/ready`, `/metrics` and `/status` inside the network only.

## Processors

| Task type | Queue | What it does | Limits |
|---|---|---|---|
| `CSV_PROCESSING` | standard | Parses with `csv-parse`. Profiles each column (inferred type, missing values, distinct count, min/max/mean/median/stddev, top values). Optionally validates against a declared schema. | 1 MB, 50,000 rows, 100 columns, 64 KB per record |
| `PDF_REPORT` | compute | Renders a real A4 PDF with PDFKit: title, description, summary, paginated table with repeated headers, page numbers. | 1,000 rows × 12 columns |
| `DATA_COMPRESSION` | standard | gzip at the requested level, verifies the round trip by SHA-256, returns the `.gz` artifact. | 2 MB |
| `CPU_BENCHMARK` | compute | `prime-sieve`, `sha256-chain` or `matrix-multiply` (deterministic LCG input) in a `worker_thread`. | 60 s wall clock, 256 MB heap, per-algorithm size caps |

No processor executes user-supplied code or shell commands.

## Runtime behaviour

- **Concurrency:** `WORKER_CONCURRENCY` jobs per queue per replica (default 2).
- **Lifecycle:** each job calls task-service `start`, then throttled `progress` calls (every 500 ms at most, plus a 10 s keep-alive), then `complete` or `fail`.
- **Retries:** errors other than `PermanentJobError` are retried by BullMQ with exponential backoff until `attempts` is exhausted. Permanent errors throw `UnrecoverableError`.
- **Duplicates:** `start` may answer `proceed: false` (cancelled, already completed, superseded), in which case the job is acknowledged without work. A `409 STALE_ATTEMPT` means another worker owns the task, so the result is discarded.
- **Crash recovery:** the BullMQ lock lasts 30 s and is renewed while the job runs. If a replica dies, another one reclaims the job after the next stalled check.
- **Graceful shutdown:** on SIGTERM the worker publishes `draining`, waits up to `SHUTDOWN_TIMEOUT_MS` (25 s) for active jobs, aborts them only after that, publishes `stopped`, and exits.
- **Heartbeat:** every 5 s it writes `taskflow:worker:<id>` (JSON) and `ZADD taskflow:workers` to Redis.

## Configuration

| Variable | Default |
|---|---|
| `REDIS_URL`, `TASK_SERVICE_URL`, `INTERNAL_SERVICE_TOKEN` | required |
| `WORKER_ID` | `<hostname>-<pid>` |
| `WORKER_QUEUES` | `standard,compute` |
| `WORKER_CONCURRENCY` | `2` |
| `JOB_LOCK_DURATION_MS` / `STALLED_CHECK_INTERVAL_MS` / `MAX_STALLED_COUNT` | `30000` / `30000` / `2` |
| `HEARTBEAT_INTERVAL_MS` | `5000` |
| `SHUTDOWN_TIMEOUT_MS` | `25000` (keep below the container stop grace period, 30 s) |

## Tests

```bash
npm run test:infra:up
npm test -w @taskflow/worker-service
```

`tests/processors.test.ts` exercises the real processors. `tests/runtime.test.ts` runs real BullMQ workers on Redis against an in-process stand-in for task-service's internal API. It covers success, permanent failure, retry with backoff, retry exhaustion, three workers sharing a queue, duplicate delivery, heartbeats, draining on shutdown, and recovery after a worker loses its Redis connection mid-job.
