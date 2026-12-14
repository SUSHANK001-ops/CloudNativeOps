# CloudNativeOps · TaskFlow

TaskFlow is a distributed job processing platform. Users submit CSV analysis, PDF report generation, gzip compression and CPU benchmark jobs. Jobs are persisted in PostgreSQL, queued through BullMQ on Redis, executed by horizontally scalable workers, and tracked live in an operations console.

This repository is **Phase 1**: the complete application, running locally on Docker Compose and built to move to AWS (EKS, Terraform, Helm, GitHub Actions, ArgoCD) in later phases. No cloud resources are provisioned. The verified state of every quality gate is in [`docs/PHASE_1_COMPLETION_REPORT.md`](docs/PHASE_1_COMPLETION_REPORT.md).

## Problem

Background job systems fail in specific ways. A database write succeeds but the queue publish does not. Jobs are delivered twice. A worker dies mid-job. A retry overwrites a good result. Nobody can see what the queue is doing. TaskFlow handles each of these explicitly:

| Problem | Mechanism |
|---|---|
| DB and queue drift apart | Transactional outbox, plus a reconciler that rebuilds the queue from PostgreSQL ([ADR 0007](docs/decisions/0007-db-queue-consistency.md)) |
| Duplicate submissions or deliveries | Idempotency keys, deterministic job IDs, attempt fencing, one result per task ([ADR 0008](docs/decisions/0008-duplicate-jobs.md)) |
| Worker crash | BullMQ lock expiry and stalled-job reclaim. The abandoned attempt is recorded. |
| Transient vs permanent errors | Exponential-backoff retries for transient errors. Invalid input fails at once without retries. |
| Visibility | Prometheus metrics, JSON logs with request IDs, worker heartbeats, and dashboards built only from real records |

## Architecture

```mermaid
flowchart LR
  B([Browser]) --> FE[frontend<br/>nginx]
  FE -->|/api| GW[api-gateway]
  GW --> AU[auth-service]
  GW --> TS[task-service]
  AU --> PG[(PostgreSQL<br/>taskflow_auth · taskflow_tasks)]
  TS --> PG
  TS -->|outbox relay| RQ[(Redis · BullMQ)]
  RQ --> W1[worker] & W2[worker] & W3[worker]
  W1 & W2 & W3 -->|internal lifecycle API| TS
```

Only the frontend (`127.0.0.1:3000`) and the gateway (`127.0.0.1:8080`) publish ports. Services and data stores sit on internal Docker networks. Each service has its own database role, and that role can connect only to its own database. Workers have no database credentials. Full diagrams covering the auth, submission, processing and retry flows, the ER model and the metrics catalogue are in [`docs/architecture`](docs/architecture/README.md).

| Service | Port | Role |
|---|---|---|
| [frontend](services/frontend) | 8080 (host 3000) | React operations console. nginx serves it and proxies `/api`. |
| [api-gateway](services/api-gateway) | 8080 | Routing, JWT check, Redis-backed rate limits, timeouts, CORS, Helmet, request IDs, Swagger |
| [auth-service](services/auth-service) | 4001 | Users, bcrypt, JWT access tokens, rotating refresh tokens with replay detection, roles |
| [task-service](services/task-service) | 4002 | Task API and state machine, outbox relay, reconciler, queue/worker/metrics APIs |
| [worker-service](services/worker-service) | 4003 (internal) | BullMQ consumers. CPU work runs in worker threads with time and memory limits. |
| database-migrations | — | One-shot `prisma migrate deploy` per database |

## Features

- **Four real workloads:** CSV profiling and schema validation, real PDF reports from PDFKit, gzip with round-trip verification, and deterministic CPU benchmarks in `worker_threads`.
- **Task lifecycle:** create (with idempotency keys), list with search, filters, sorting and pagination, details, attempts, events, result, secure download, cancel, retry, statistics.
- **Explicit state machine** shared by the API, the workers and the UI: `PENDING → PROCESSING → COMPLETED | FAILED`, plus `CANCELLED`.
- **Authentication:** registration, login, logout, logout everywhere, session list, password change, `USER`/`ADMIN` roles, ownership checks.
- **Operations console:** overview, tasks, task detail (Overview / Execution / Events / Result), queues, workers, metrics, settings. Dark and light themes.
- **Observability:** `/health`, `/ready` and `/metrics` on every service, JSON logs, and correlated request IDs.

## Technology

| Area | Stack |
|---|---|
| Frontend | React 19, TypeScript, Vite 7, Tailwind CSS 4, shadcn/ui-style components on Radix, Lucide, TanStack Query and Table, React Hook Form, Zod, Recharts, React Router 7 |
| Backend | Node.js 24 LTS, TypeScript 5.9, Express 5, Prisma 6, PostgreSQL 16, Redis 7.4, BullMQ 5, jsonwebtoken, bcryptjs, Zod, Pino, prom-client, OpenAPI 3.1 and Swagger UI |
| Testing | Vitest, Supertest, Node test runner (black-box stack tests), k6 |
| Delivery | Multi-stage Dockerfiles (non-root, read-only rootfs, tini), Docker Compose, npm workspaces |

## Quick start

Requires Docker with Compose v2 and Node.js 22.12+.

```bash
git clone https://github.com/SUSHANK001-ops/CloudNativeOps.git && cd CloudNativeOps
npm run env:generate            # creates .env with random secrets
docker compose build
docker compose up -d
docker compose ps               # wait for (healthy)
```

- UI: <http://localhost:3000>. Register an account, then use **New task**.
- API docs: <http://localhost:8080/api/docs>

Scale the workers:

```bash
docker compose up -d --scale worker-service=3
```

More detail: [local deployment runbook](docs/runbooks/local-deployment.md) · [worker scaling](docs/runbooks/worker-scaling.md) · [failure recovery](docs/runbooks/failure-recovery.md) · [troubleshooting](docs/troubleshooting/README.md).

## Environment variables

`.env.example` documents every variable. `npm run env:generate` fills the secrets: database role passwords, Redis password, `JWT_ACCESS_SECRET` and `INTERNAL_SERVICE_TOKEN`. Compose refuses to start without them. Commonly changed values:

| Variable | Default | Effect |
|---|---|---|
| `FRONTEND_PORT` / `GATEWAY_PORT` | 3000 / 8080 | Host loopback ports |
| `WORKER_REPLICAS` / `WORKER_CONCURRENCY` | 1 / 2 | Worker capacity (concurrency is per queue) |
| `TASK_MAX_ATTEMPTS` | 3 | Automatic attempts per run |
| `ALLOW_FAULT_INJECTION` | true | Enables `failFirstAttempts` on benchmarks for retry testing |
| `BOOTSTRAP_ADMIN_EMAIL` / `BOOTSTRAP_ADMIN_PASSWORD` | empty | Creates an initial administrator |
| `COOKIE_SECURE` | false | Set to true behind HTTPS |
| `RATE_LIMIT_MAX` / `AUTH_RATE_LIMIT_MAX` | 600 / 20 | Per-IP limits at the gateway |

Per-service variables are listed in each service README.

## API

The gateway serves everything under `/api/v1`: `auth`, `users`, `tasks`, `queues`, `workers`, `metrics`. See the [API guide](docs/api/README.md) for conventions, error codes, input limits and a curl walkthrough. The OpenAPI spec is at [`services/api-gateway/openapi/openapi.yaml`](services/api-gateway/openapi/openapi.yaml).

## Testing

```bash
npm ci
npm run typecheck && npm run lint
npm run test:infra:up && npm test        # unit and service integration tests (real PostgreSQL/Redis)
docker compose up -d
npm run test:smoke                       # end to end: 4 job types, results, DB persistence
npm run test:stack                       # black-box tests through the gateway
npm run test:resilience                  # scale to 3, SIGKILL recovery, SIGTERM drain, restart
k6 run tests/load/taskflow.k6.js         # bounded load test
```

See the [test execution guide](docs/runbooks/testing.md) for what each suite covers.

## Repository layout

```text
services/        frontend, api-gateway, auth-service, task-service, worker-service
packages/        shared-types (contracts, schemas, state machine), shared-utils (logging, metrics, HTTP, JWT, shutdown), config (tsconfig)
tests/           integration (stack, resilience), smoke, load (k6)
scripts/         env generator, PostgreSQL init, migrations image
docs/            architecture, api, decisions (ADRs), runbooks, troubleshooting, completion report
infrastructure/  kubernetes/   Phase 2 placeholders
```

## Security

- **Secrets:** generated per environment into a git-ignored `.env`. Placeholders and secrets shorter than 32 characters are rejected at startup.
- **Passwords:** bcrypt, cost 12.
- **Tokens:** short-lived JWTs with the algorithm, issuer and audience pinned. Refresh tokens are stored hashed, rotated on every use, and reuse is detected.
- **Authorization:** checked at the gateway and again in each service. Other users' tasks return 404.
- **Edge protection:** rate limits, body-size limits, path-traversal rejection, Helmet with CSP, a CORS allowlist, and safe downloads (`attachment`, `nosniff`, a sandbox CSP, allowlisted content types).
- **Containers:** non-root, read-only root filesystem, all capabilities dropped, `no-new-privileges`.
- **Logs:** authorization headers, cookies, tokens and password fields are redacted.

**Local limitations:** traffic is plain HTTP, so cookies are not `Secure` by default. HS256 means every verifier holds the signing key. A single shared internal token authenticates workers. Fault injection is enabled. These limitations and the Phase 2 fixes for each are listed in the completion report.

## Roadmap

| Phase | Scope |
|---|---|
| 2 | Terraform: VPC, EKS, RDS, ElastiCache, ECR, S3 for artifacts, Secrets Manager |
| 3 | Helm charts, GitHub Actions (build, test, scan, push), ArgoCD GitOps |
| 4 | Prometheus, Grafana, Loki, OpenTelemetry with Tempo/Jaeger; KEDA autoscaling on queue depth |
| 5 | Hardening: TLS everywhere, RS256 + JWKS, mTLS or per-workload service identity, NetworkPolicies, image signing |
