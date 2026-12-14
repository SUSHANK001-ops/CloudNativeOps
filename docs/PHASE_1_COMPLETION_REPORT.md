# Phase 1 completion report: TaskFlow

Date: 14 December 2026 · Environment: Windows 11, Docker Desktop (Engine 29.9.2, Compose 5.6.1), Node.js 24.19

All results below come from commands actually run in this environment. Nothing was assumed.

## 1. Implemented features

| Area | Delivered |
|---|---|
| API gateway | Explicit route table; edge JWT verification; Redis-backed per-IP rate limits (global plus failed-credential limit); 15 s upstream timeout (504) and unavailable upstream (502); 3 MB body limit; path-traversal rejection; Helmet with CSP; CORS allowlist; request-ID propagation; client `X-Internal-Token` stripped; API latency series; Swagger UI at `/api/docs` |
| auth-service | Register, login, logout, logout-all, sessions, profile, password change; bcrypt (cost 12); HS256 access tokens (15 min, alg/iss/aud pinned); hashed refresh tokens with rotation, replay detection (family revocation) and concurrent-refresh safety; `USER`/`ADMIN` roles; admin user list and role change; bootstrap admin |
| task-service | Create (Zod-validated, idempotency keys with body hash), list (search, status/type/queue filters, sort, pagination, admin scope), detail, attempts, events, result, secure download, cancel, retry, stats, recent events; shared state machine enforced with row locks; transactional outbox with `SKIP LOCKED` relay; reconciler under an advisory lock; queue/worker/metrics APIs; queue-depth sampler; internal lifecycle API with attempt fencing |
| worker-service | CSV profiling and schema validation; real PDF (PDFKit, paginated); gzip with round-trip verification; deterministic CPU benchmarks in `worker_threads` (60 s, 256 MB limits); BullMQ with exponential backoff, `UnrecoverableError` for permanent failures, stalled-job recovery; Redis heartbeats; graceful drain; Prometheus metrics |
| Database | Two Prisma schemas and migrations: `users`, `refresh_tokens`, `tasks`, `task_attempts`, `task_events`, `task_results`, `outbox_events`. UUIDs, foreign keys, unique constraints and query-driven indexes. One role per database, with `CONNECT` revoked from `PUBLIC` |
| Frontend | Login, register, overview, tasks, task detail (Overview / Execution / Events / Result), queues, workers, metrics, settings. All views use live API data. Dark and light themes; responsive down to 390 px |
| Containers | Six multi-stage images (non-root, tini, health checks); Compose with three networks (two internal), read-only root filesystems, dropped capabilities, migrations job, scalable workers; dev hot-reload override; disposable test infrastructure |
| Tests | Unit, service integration (real PostgreSQL/Redis), black-box stack tests, end-to-end smoke test, resilience script, k6 script, UI screenshot script |
| Docs | README, architecture with 7 Mermaid diagrams, API guide and OpenAPI 3.1 spec, 9 ADRs, runbooks (deployment, scaling, failure recovery, testing), troubleshooting guide, per-service READMEs |

## 2. Architecture summary

Browser → nginx (frontend) → api-gateway → {auth-service, task-service}. task-service writes tasks and outbox rows in one transaction and relays them to BullMQ queues `standard` and `compute`. Stateless workers consume jobs and report every lifecycle step to task-service's internal API. Workers hold no database credentials. PostgreSQL is the source of truth, and Redis holds derived state that the reconciler can rebuild. Details: [`architecture/README.md`](architecture/README.md) and [`decisions/`](decisions/README.md).

## 3. Tests executed and results

| Suite | Command | Result |
|---|---|---|
| TypeScript, all 8 workspaces | `npm run typecheck` | **pass**, 0 errors |
| ESLint | `npm run lint` | **pass**, 0 errors, 0 warnings |
| shared-types (state machine, schemas) | `vitest` | **8 / 8 pass** |
| auth-service integration | `npm test -w @taskflow/auth-service` | **16 / 16 pass** |
| task-service integration | `npm test -w @taskflow/task-service` | **32 / 32 pass** |
| worker-service processors and runtime | `npm test -w @taskflow/worker-service` | **20 / 20 pass** |
| api-gateway | `npm test -w @taskflow/api-gateway` | **13 / 13 pass** |
| Stack (black box via gateway) | `npm run test:stack` | **16 / 16 pass** (76 s) |
| End-to-end smoke | `npm run test:smoke` | **14 / 14 steps pass**. Run twice: on the first stack start, and again after recreating the slimmed images |
| Resilience | `npm run test:resilience` | **6 / 6 pass** on the second run (see section 7) |
| Frontend production build | `npm run build -w @taskflow/frontend` | **pass** |
| k6 load | `tests/load/taskflow.k6.js` | **written, not executed**. k6 is not installed here, and the load profile is meant for Phase 2 baselining |

Total automated checks executed: 89 unit and service-integration tests, 16 stack tests, 14 smoke steps and 6 resilience checks.

The test runs verified these key behaviours:

- **Real jobs.** All four job types completed with validated output: a CSV report with correct statistics, gzip that decompresses back to the input byte for byte, a PDF with a `%PDF-` header and SHA-256 matching the stored digest, and a benchmark that found 9,592 primes below 100,000.
- **Persistence.** PostgreSQL holds exactly one `SUCCEEDED` attempt, one result and one published outbox row per task, checked with `psql` in the smoke test.
- **Retries.** Automatic retries ran with backoff: 3 attempts, and 2 `RETRY_SCHEDULED` events. A manual retry after exhausting attempts brought the task to `COMPLETED` on attempt 4.
- **Permanent failures.** Malformed CSV failed once, with no retries.
- **Three workers.** Three replicas processed 18 jobs, spread over all three, each with exactly one attempt and one result.
- **SIGKILL.** Killing a worker mid-job led to the job being reclaimed by another replica after about 50 s. Attempts were recorded as `ABANDONED` then `SUCCEEDED`, with exactly one result.
- **SIGTERM.** On SIGTERM, a worker finished its in-flight job (`forced:false`), exited with code 0, and the container stopped in 5 s.
- **Drain timeout.** A job longer than the 25 s drain window was aborted (`WORKER_SHUTDOWN`) and re-run on another replica.
- **task-service restart.** A task-service restart lost no work.
- **Security.** Refresh-token replay revoked the session family. Other users' tasks returned 404 on every route. PostgreSQL, Redis and the internal services publish no host ports, and the gateway and frontend bind only to 127.0.0.1.

## 4. Docker build status

| Image | Status | Size |
|---|---|---|
| taskflow/frontend | built | 76 MB |
| taskflow/api-gateway | built | 294 MB |
| taskflow/worker-service | built | 316 MB |
| taskflow/auth-service | built | 413 MB (down from 561 MB after pruning the Prisma CLI) |
| taskflow/task-service | built | 428 MB (down from 577 MB) |
| taskflow/database-migrations | built | 699 MB (includes the Prisma CLI by design) |

## 5. Service health status

From `docker compose ps` at the time of writing, with `--scale worker-service=3`: postgres, redis, auth-service, task-service, api-gateway, frontend and all three worker-service replicas were `running (healthy)`. database-migrations exited 0. `/health`, `/ready` and `/metrics` answered 200 on the gateway, auth, task and worker services (stack test).

## 6. UI verification

Headless Chrome screenshots were taken with `scripts/ui-screenshots.mjs` and reviewed. They are in [`docs/screenshots`](screenshots): every page in dark and light themes at 1440 px, plus overview, tasks and workers at 390 px (mobile) and overview at 820 px (tablet). The review found and fixed two defects:

1. `tailwind-merge` dropped the custom `text-metric` size, so headline metrics rendered at body size. The custom tokens are now registered.
2. The empty state was clipped inside the horizontally scrolling table on mobile. It now renders outside the scroll area.

Testing was not performed with a screen reader or across browsers. Only Chromium was used.

## 7. Issues found and fixed during verification

| Issue | Fix |
|---|---|
| Migration SQL was corrupted by PowerShell output redirection | Regenerated with `prisma migrate diff --output` |
| Vitest `globalSetup` did not receive `test.env` (no `DATABASE_URL`) | Pass the project config env to `prisma migrate reset` |
| Worker metrics imported config, which validated env during tests | Split constants into `constants.ts` |
| Gateway proxy timeout was reported as 502 instead of 504 | Detect timeouts by elapsed time |
| Gateway crash-looped at startup: the rate-limit store sent a command before Redis connected, with the offline queue disabled | Wait for Redis, and enable the offline queue with bounded retries |
| Frontend image was missing the shared tsconfig | Copy `packages/config` |
| Resilience test #4 failed on the first run: the test job (about 30 s) exceeded the 25 s drain window, so the worker correctly aborted it | Split into two checks: drain within the window, and abort plus re-run beyond it. Both pass. |
| Prisma CLI and TypeScript installed into runtime images as peer dependencies of `@prisma/client` | Pruned in the production-dependency stage (about 150 MB less per image) |

## 8. Known issues and limitations

- **Network:** registry downloads in this environment were unreliable (npm `ETIMEDOUT`/`ECONNRESET`, Docker Hub TLS timeouts). Builds succeeded after retries. The Dockerfiles now set long fetch timeouts and 8 retries.
- **Image size:** service images are 290–430 MB. Most of the size is the Node Alpine base plus `node_modules`. A distroless base, or bundling with esbuild, would cut this further.
- **Artifact storage:** artifacts are stored in PostgreSQL `bytea` (10 MB cap). This works but does not scale, so Phase 2 should move them to S3.
- **Worker counters:** worker counters (completed, failed, average) are per process and reset when a worker restarts. Durable history lives in the Metrics page.
- **Live updates:** they use polling (1.5–15 s), not SSE or WebSockets.
- **Stall recovery delay:** recovering a stalled job takes 30–60 s, set by the lock duration and the stalled-check interval. That is a deliberate trade-off against false positives on busy workers.
- **Missing admin UI:** there is no admin UI for user management. The API exists (`GET /users`, `PATCH /users/:id/role`).
- **Bulk actions:** there are no bulk retry or bulk cancel actions.
- **k6:** the load test was not executed.

## 9. Security limitations (local development)

- **Plain HTTP:** traffic is unencrypted, and `COOKIE_SECURE=false` by default.
- **HS256:** all verifiers hold the signing secret. Recommended: RS256/EdDSA with JWKS.
- **Access tokens:** they cannot be revoked before expiry (15 min window).
- **Internal token:** one shared static token authenticates all workers to task-service. Recommended: per-workload identity (mTLS or projected service-account tokens).
- **Fault injection:** enabled by default (`ALLOW_FAULT_INJECTION=true`) for resilience testing. Disable it outside local development.
- **Redis rate limiter:** fails open if Redis is unavailable.
- **Supply chain:** no image scanning, SBOM, signing or dependency audit gate yet.
- **Bootstrap admin:** if used, the bootstrap admin password sits in `.env`.

## 10. Missing functionality against the brief

None of the required features were removed. Items that are partial or not done:

| Item | Status |
|---|---|
| k6 load test execution | Script delivered; not run (k6 not installed) |
| SSE live updates | Not implemented. Polling was chosen (the brief allowed either) |
| Admin user-management screen | API only |
| Accessibility audit | Keyboard paths, ARIA labels, reduced motion and status-not-by-colour were implemented. No automated axe or screen-reader audit was run |

## 11. Commands to run the application

```bash
npm run env:generate
docker compose build
docker compose up -d
docker compose up -d --scale worker-service=3
docker compose ps
docker compose logs -f
# UI  http://localhost:3000   ·   API docs  http://localhost:8080/api/docs
npm run test:smoke && npm run test:stack && npm run test:resilience
```

## 12. Recommendations for Phase 2

1. **Terraform:** VPC, EKS (separate API and worker node groups), RDS PostgreSQL, ElastiCache Redis, ECR, S3 for artifacts, Secrets Manager.
2. **Helm charts per service:** map `/health` and `/ready` to liveness and readiness probes. Run migrations as a pre-upgrade Job. Add NetworkPolicies mirroring the internal Compose networks.
3. **KEDA autoscaling:** scale workers on `taskflow_queue_jobs{state="waiting"}`, with `terminationGracePeriodSeconds` of 30 or more.
4. **GitHub Actions:** typecheck, lint, test with service containers, build, scan (Trivy), SBOM, push to ECR. ArgoCD for GitOps.
5. **Observability:** Prometheus scrape config, Grafana dashboards built from the metric catalogue, Loki for the JSON logs, and OpenTelemetry tracing propagated through the BullMQ payload.
6. **Security:** close the gaps in section 9. TLS at the ingress plus `COOKIE_SECURE=true`, asymmetric JWTs, workload identity, `ALLOW_FAULT_INJECTION=false`.
7. **k6 baseline:** run the k6 profile against the EKS deployment to set baseline SLOs.
