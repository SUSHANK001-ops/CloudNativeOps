# TaskFlow architecture

This page describes the system as implemented in Phase 1. The design rationale for each major choice is in [`../decisions`](../decisions).

## System architecture

```mermaid
flowchart TB
  user([Browser])
  subgraph edge[edge network]
    fe[frontend<br/>nginx :8080<br/>host 127.0.0.1:3000]
    gw[api-gateway<br/>Express :8080<br/>host 127.0.0.1:8080]
  end
  subgraph backend[backend network - internal]
    auth[auth-service :4001]
    task[task-service :4002<br/>API + outbox relay + reconciler + sampler]
    w1[worker-service]
    w2[worker-service]
    w3[worker-service]
  end
  subgraph data[data network - internal]
    pg[(PostgreSQL 16<br/>taskflow_auth / taskflow_tasks)]
    redis[(Redis 7<br/>BullMQ, heartbeats,<br/>rate limits, samples)]
  end
  user -->|HTTPS in later phases| fe
  fe -->|/api reverse proxy| gw
  gw -->|/api/v1/auth, /users| auth
  gw -->|/api/v1/tasks, /queues, /workers, /metrics| task
  gw --- redis
  auth --> pg
  task --> pg
  task -->|publish jobs| redis
  w1 & w2 & w3 -->|consume| redis
  w1 & w2 & w3 -->|/internal lifecycle API| task
```

Only the frontend and gateway publish ports, and both bind to `127.0.0.1`. The `backend` and `data` networks are Docker `internal` networks, so they have no route to the outside.

## Services

| Service | Responsibility | State it owns | Depends on |
|---|---|---|---|
| frontend | Static React SPA served by unprivileged nginx. Proxies `/api` to the gateway so the browser sees one origin. | None | api-gateway |
| api-gateway | Public entry point: route table, JWT check, rate limits (Redis-backed), request timeouts, CORS, Helmet, request IDs, body-size limit, API latency series, Swagger UI. | Rate-limit counters and latency aggregates in Redis | auth-service, task-service, Redis |
| auth-service | Users, password hashing (bcrypt), access tokens (JWT HS256, 15 min), refresh token rotation with replay detection, sessions, roles. | `taskflow_auth` database | PostgreSQL |
| task-service | Task API and state machine, idempotent creation, transactional outbox relay, reconciler, queue/worker/metrics read APIs, queue depth sampler, internal lifecycle API for workers. | `taskflow_tasks` database | PostgreSQL, Redis |
| worker-service | Stateless BullMQ consumers for the `standard` and `compute` queues. Runs the four processors, reports lifecycle to task-service, publishes heartbeats. | Heartbeat keys in Redis | Redis, task-service |
| database-migrations | One-shot job: `prisma migrate deploy` for each database using that service's own role. | — | PostgreSQL |

## Data ownership

```mermaid
erDiagram
  USERS ||--o{ REFRESH_TOKENS : has
  USERS {
    uuid id PK
    varchar email UK
    varchar display_name
    varchar password_hash
    enum role
    timestamptz created_at
    timestamptz last_login_at
  }
  REFRESH_TOKENS {
    uuid id PK
    uuid user_id FK
    uuid family_id
    char64 token_hash UK
    timestamptz expires_at
    timestamptz revoked_at
    varchar revoked_reason
    uuid replaced_by_id
  }
  TASKS ||--o{ TASK_ATTEMPTS : has
  TASKS ||--o{ TASK_EVENTS : has
  TASKS ||--o| TASK_RESULTS : has
  TASKS ||--o{ OUTBOX_EVENTS : has
  TASKS {
    uuid id PK
    uuid user_id "auth user, by value"
    enum type
    enum status
    varchar queue
    jsonb input
    varchar idempotency_key "unique per user"
    char64 request_hash
    int attempt_count
    int enqueue_sequence
    uuid current_attempt_id
    timestamptz last_heartbeat_at
  }
  TASK_ATTEMPTS {
    uuid id PK
    uuid task_id FK
    int attempt_number "unique per task"
    enum status
    varchar worker_id
    varchar bull_job_id
    int duration_ms
  }
  TASK_EVENTS {
    uuid id PK
    uuid task_id FK
    enum type
    varchar message
    jsonb metadata
  }
  TASK_RESULTS {
    uuid id PK
    uuid task_id FK,UK
    uuid attempt_id
    jsonb summary
    bytea artifact
    char64 artifact_sha256
  }
  OUTBOX_EVENTS {
    uuid id PK
    uuid aggregate_id FK
    varchar event_type
    jsonb payload
    timestamptz available_at
    timestamptz published_at
    int attempts
  }
```

- `taskflow_auth` is owned by the `taskflow_auth` role. `taskflow_tasks` is owned by `taskflow_tasks`. `CONNECT` is revoked from `PUBLIC` on both databases (`scripts/postgres-init`), so each service can connect only to its own database. This is enforced by PostgreSQL, not by convention.
- `tasks.user_id` refers to an auth user by value. There is no cross-database foreign key. task-service trusts the `sub` claim of a verified JWT.
- Workers have no database credentials at all.
- Schemas: `services/auth-service/prisma/schema.prisma` and `services/task-service/prisma/schema.prisma`. Migrations sit next to each schema.

Indexes support the actual queries: `(user_id, created_at DESC)` for the task list, `(user_id, status)` for filters, `(status, updated_at)` for the reconciler, `(published_at, available_at)` for the outbox relay, `(task_id, created_at)` for event timelines, and `finished_at`/`started_at` on attempts for the time-series queries.

## Authentication flow

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant G as api-gateway
  participant A as auth-service
  participant DB as taskflow_auth
  B->>G: POST /api/v1/auth/login {email, password}
  G->>A: POST /v1/auth/login (credential rate limit applies)
  A->>DB: find user, bcrypt.compare (dummy hash if no user)
  A->>DB: insert refresh_tokens(sha256(token), family_id)
  A-->>B: 200 {accessToken (15 min)} + Set-Cookie tf_refresh (HttpOnly, SameSite=Strict, Path=/api/v1/auth)
  Note over B: access token kept in memory only
  B->>G: GET /api/v1/tasks (Bearer)
  G->>G: verify JWT (alg, iss, aud pinned)
  G->>A: (not involved) request forwarded to task-service, which verifies again
  B->>G: POST /api/v1/auth/refresh (cookie)
  G->>A: forward
  A->>DB: UPDATE ... SET revoked_at WHERE id=? AND revoked_at IS NULL
  alt token still current
    A->>DB: insert successor in same family
    A-->>B: 200 new access token + rotated cookie
  else token already rotated (replay)
    A->>DB: revoke whole family
    A-->>B: 401 REFRESH_TOKEN_REUSED
  end
```

## Task submission flow

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant G as api-gateway
  participant T as task-service
  participant DB as taskflow_tasks
  participant R as Redis (BullMQ)
  B->>G: POST /api/v1/tasks + Idempotency-Key
  G->>T: forward (JWT verified)
  T->>T: validate with shared Zod schema
  T->>DB: lookup (user_id, idempotency_key)
  alt key seen with same body hash
    T-->>B: 200 existing task, Idempotent-Replayed: true
  else new
    T->>DB: BEGIN; insert task; insert CREATED event; insert outbox row; COMMIT
    T-->>B: 201 task (PENDING)
    T->>T: trigger relay
    T->>DB: SELECT ... FOR UPDATE SKIP LOCKED (outbox)
    T->>R: queue.add(jobId = task_<id>_<seq>)
    T->>DB: mark outbox row published; insert ENQUEUED event
  end
```

## Worker processing flow

```mermaid
sequenceDiagram
  autonumber
  participant R as Redis (BullMQ)
  participant W as worker-service
  participant T as task-service /internal
  participant DB as taskflow_tasks
  R->>W: job {taskId, type, enqueueSequence}
  W->>T: POST /internal/tasks/:id/start {workerId, bullJobId}
  T->>DB: SELECT ... FOR UPDATE; check job is current and status PENDING/PROCESSING
  alt task cancelled / completed / superseded
    T-->>W: {proceed: false}
    W->>R: ack job (no work done)
  else
    T->>DB: insert attempt N, task -> PROCESSING, STARTED event
    T-->>W: {proceed: true, attemptId, input}
    loop while running (throttled)
      W->>T: /progress {attemptId, %} (also a liveness heartbeat)
    end
    W->>W: run processor (CPU work in a worker_thread)
    W->>T: /complete {attemptId, summary, artifact}
    T->>DB: insert result (unique per task), attempt SUCCEEDED, task COMPLETED
    W->>R: ack job
  end
```

## Retry and failure handling

```mermaid
stateDiagram-v2
  [*] --> PENDING: create (outbox)
  PENDING --> PROCESSING: worker start
  PENDING --> CANCELLED: user cancel
  PROCESSING --> COMPLETED: complete
  PROCESSING --> PENDING: transient failure, attempts left (BullMQ exponential backoff)
  PROCESSING --> PROCESSING: lock expired, job reclaimed (old attempt ABANDONED)
  PROCESSING --> FAILED: permanent failure, or attempts exhausted, or worker lost (reconciler)
  FAILED --> PENDING: user retry (new enqueue sequence)
  COMPLETED --> [*]
  CANCELLED --> [*]
```

| Failure | Detection | Outcome |
|---|---|---|
| Invalid or malformed input (`PermanentJobError`) | Processor | `FAILED` immediately. The job is moved to BullMQ's failed set with `UnrecoverableError`, so no retries run. |
| Transient error (dependency down, injected fault) | Processor throws | `PENDING` with a `RETRY_SCHEDULED` event. BullMQ redelivers after `2 s × 2^(n-1)`. After `maxAttempts` (3) the task becomes `FAILED`. |
| Worker crashes mid-job | BullMQ lock (30 s) not renewed; stalled check every 30 s | Job is redelivered. The new start call marks the old attempt `ABANDONED` and creates a new one. |
| Stale worker reports after losing its lock | `currentAttemptId` mismatch | `409 STALE_ATTEMPT`. The stale worker discards its result. |
| Job stalls more than `maxStalledCount` (2), or the job vanishes | Reconciler: `PROCESSING` with no heartbeat for 120 s and a job that is not waiting or active | `FAILED` with `WORKER_LOST`. The user can retry. |
| Redis loses a queued job | Reconciler: `PENDING` for over 60 s with no live job | New enqueue sequence written to the outbox (`REQUEUED`). |
| Redis unavailable at publish time | Outbox publish error | Row is kept with exponential `available_at` backoff, up to 60 s. |
| Benchmark exceeds 60 s or 256 MB | Thread timer, V8 resource limits | Thread terminated. `FAILED` (`EXECUTION_LIMIT_EXCEEDED` / `MEMORY_LIMIT_EXCEEDED`). |

## Service communication contracts

```mermaid
flowchart LR
  FE[frontend] -- "HTTP /api/v1/* (same origin)" --> GW[api-gateway]
  GW -- "HTTP /v1/auth/*, /v1/users/*<br/>X-Request-Id" --> AU[auth-service]
  GW -- "HTTP /v1/tasks|queues|workers|metrics/*<br/>Bearer JWT, X-Request-Id" --> TS[task-service]
  TS -- "BullMQ add<br/>QueueJobPayload" --> RQ[(Redis)]
  RQ -- "BullMQ job" --> WK[worker-service]
  WK -- "HTTP /internal/tasks/:id/{start,progress,complete,fail}<br/>X-Internal-Token" --> TS
  WK -- "SET taskflow:worker:{id}<br/>ZADD taskflow:workers" --> RQ
  TS -- "MGET heartbeats, queue counts" --> RQ
```

The contracts live in `packages/shared-types`:

- `QueueJobPayload` and `buildJobId()` (`src/queue.ts`). The payload carries IDs only. Task input stays in PostgreSQL.
- `StartAttemptRequest/Response`, `ProgressRequest`, `CompleteAttemptRequest`, `FailAttemptRequest` (`src/queue.ts`)
- Public DTOs (`src/api.ts`) and input schemas (`src/tasks.ts`). The same Zod schemas run in the browser, the task-service API and the worker.
- `TASK_TRANSITIONS` (`src/state-machine.ts`)

The gateway strips any client-supplied `X-Internal-Token` header, and `/internal` is not in its route table.

## Observability

Every backend service exposes:

- `GET /health`: liveness. It reports only that the process is serving HTTP.
- `GET /ready`: readiness. It runs dependency checks and returns 503 when a check fails or during shutdown.
- `GET /metrics`: Prometheus text format.

Metric names use the `taskflow_` prefix. Labels are bounded: method, route template, status code, queue, task type, outcome. No user IDs or task IDs appear in labels.

| Metric | Type | Service |
|---|---|---|
| `taskflow_http_request_duration_seconds` | histogram | all |
| `taskflow_http_requests_total`, `taskflow_http_errors_total` | counter | all |
| `taskflow_auth_events_total{event,outcome}` | counter | auth |
| `taskflow_tasks_created_total{type}`, `taskflow_task_transitions_total{type,to}` | counter | task |
| `taskflow_outbox_publish_total{outcome}`, `taskflow_outbox_unpublished` | counter, gauge | task |
| `taskflow_queue_jobs{queue,state}` | gauge | task |
| `taskflow_reconciler_actions_total{action}` | counter | task |
| `taskflow_jobs_processed_total{queue,type,outcome}` | counter | worker |
| `taskflow_job_duration_seconds{queue,type,outcome}` | histogram | worker |
| `taskflow_worker_active_jobs{queue}`, `taskflow_worker_up` | gauge | worker |
| `taskflow_gateway_upstream_errors_total`, `taskflow_gateway_rate_limited_total` | counter | gateway |

Logs are single-line JSON from Pino, with `service`, `requestId` (propagated from the gateway via `X-Request-Id`), and `taskId`/`jobId` on worker logs. Authorization headers, cookies, the internal token, and password/token fields are redacted.

OpenTelemetry readiness: request IDs already flow end to end. Adding `@opentelemetry/sdk-node` with HTTP, Express, ioredis and Prisma instrumentation is a bootstrap change in each `main.ts`. The trace context could also ride in the BullMQ job payload.
