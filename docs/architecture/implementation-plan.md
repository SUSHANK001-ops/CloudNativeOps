# TaskFlow Phase 1 — Architecture and Implementation Plan

This document was written before implementation began and records the design that the code follows. Where the implementation diverged, the divergence is noted in `docs/PHASE_1_COMPLETION_REPORT.md`.

## Service responsibilities

| Service | Port | Owns | Talks to |
|---|---|---|---|
| frontend (nginx) | 8080 in container, 3000 on host | Static SPA bundle | api-gateway (`/api` reverse proxy) |
| api-gateway | 8080 | Nothing persistent. Rate-limit counters and API latency samples in Redis | auth-service, task-service, Redis |
| auth-service | 4001 | `taskflow_auth` database: `users`, `refresh_tokens` | PostgreSQL |
| task-service | 4002 | `taskflow_tasks` database: `tasks`, `task_attempts`, `task_events`, `task_results`, `outbox_events` | PostgreSQL, Redis/BullMQ |
| worker-service | 4003 (internal, not published) | Nothing persistent. Heartbeat keys in Redis | Redis/BullMQ, task-service internal API |

### Key decision: workers do not hold database credentials

Workers report every lifecycle transition (start, progress, complete, fail) to task-service over an internal HTTP API protected by a shared service token. This gives three properties:

1. The task state machine is enforced in exactly one place (task-service).
2. Only task-service writes to task-owned tables, which satisfies the ownership rule.
3. Workers stay stateless and need only Redis plus one internal URL. This is least privilege for the component that executes user-supplied input.

The cost is one extra network hop per transition. Progress reports are throttled to limit that cost.

## Consistency between PostgreSQL and the queue

Task creation writes the `Task` row and an `OutboxEvent` row in one database transaction. An outbox relay inside task-service polls `outbox_events` with `FOR UPDATE SKIP LOCKED` and publishes to BullMQ with a deterministic job ID (`<taskId>.<enqueueSequence>`). BullMQ rejects a duplicate job ID, so publishing twice (for example, after a crash between publish and mark-published) does not create a second job. Several task-service replicas can run the relay safely because of `SKIP LOCKED`.

A reconciler in task-service also handles the remaining gaps:

- A task is `PENDING` but its job is missing from Redis, for example after Redis data loss. The reconciler writes a new outbox event.
- A task is `PROCESSING` but its BullMQ job has failed or disappeared, for example after stalled retries were exhausted while the worker was dead. The reconciler marks the task `FAILED` so the user can retry it.

## Task state machine

```
PENDING    -> PROCESSING | CANCELLED
PROCESSING -> COMPLETED | FAILED | PENDING (automatic retry scheduled) | PROCESSING (stalled job reclaimed)
FAILED     -> PENDING (manual retry)
COMPLETED, CANCELLED: terminal
```

## Duplicate delivery and idempotent processing

- Each start call allocates a new `TaskAttempt` (monotonic `attemptNumber`) and records it as `task.currentAttemptId`.
- Complete and fail calls must reference the current attempt. Calls from a stale attempt (a worker that lost its lock) are rejected with `409`.
- If a start call arrives for a task that is already `COMPLETED` or `CANCELLED`, the response is `proceed: false`. The worker acknowledges the job without doing any work.
- `TaskResult.taskId` is unique, and a result is written only in the same transaction that moves the task to `COMPLETED`. A retry therefore cannot overwrite an existing result.

## Queue contract

Queues: `standard` (CSV processing, data compression) and `compute` (PDF report, CPU benchmark).

Job payload (`QueueJobPayload` in `@taskflow/shared-types`): `{ taskId, type, enqueueSequence, enqueuedAt }`. The task input is not placed in Redis. The worker fetches it from task-service when the attempt starts, so the database stays the single source of truth.

Job options: `attempts = task.maxAttempts` (default 3), exponential backoff with a 2 s base, `removeOnComplete`/`removeOnFail` bounded by age and count.

## Authentication model

- Access token: HS256 JWT, 15 minutes, returned in the response body and held in memory by the SPA.
- Refresh token: 48 random bytes. Only its SHA-256 hash is stored. It is sent as an `HttpOnly; SameSite=Strict; Path=/api/v1/auth` cookie.
- Rotation: every refresh revokes the presented token and issues a new one in the same family. If an already-rotated token is presented again, the whole family is revoked (replay detection).
- The gateway verifies the JWT on protected routes. task-service verifies it again (defence in depth) and enforces ownership.

## Delivery stages

1. Monorepo, shared packages, Prisma schemas and migrations.
2. auth-service, task-service (API, outbox, reconciler, analytics), worker-service, api-gateway.
3. Frontend design system, shell, pages.
4. Dockerfiles, Compose, migrations job.
5. Unit tests, service integration tests (real PostgreSQL and Redis), black-box stack tests, smoke test, resilience tests, k6 script.
6. Documentation and completion report.
