# api-gateway

The only public backend entry point. Port `8080` (published on `127.0.0.1:8080`).

## Route table

| Public prefix | Upstream | Upstream path |
|---|---|---|
| `/api/v1/auth/*` | auth-service | `/v1/auth/*` |
| `/api/v1/users/*` | auth-service | `/v1/users/*` |
| `/api/v1/tasks/*`, `/queues`, `/workers`, `/metrics/*` | task-service | `/v1/...` |
| `/api/v1/metrics/api-latency` | gateway itself | latency aggregates from Redis |
| `/api/docs`, `/api/openapi.json` | gateway itself | Swagger UI and spec (`openapi/openapi.yaml`) |

Anything else returns 404. `/internal/*` is never routed.

## Edge behaviour

- **Authentication:** JWT verified for everything except register, login, refresh and logout.
- **Rate limits** (Redis store, shared across replicas): `RATE_LIMIT_MAX` requests per `RATE_LIMIT_WINDOW_MS` per IP (600/min by default). Failed credential attempts are limited separately (`AUTH_RATE_LIMIT_MAX` per 15 min, default 20).
- **Timeouts:** `UPSTREAM_TIMEOUT_MS` (15 s). A timeout returns 504 `UPSTREAM_TIMEOUT`; a connection failure returns 502 `UPSTREAM_UNAVAILABLE`.
- **Request size:** `Content-Length` above `MAX_BODY_BYTES` (3 MB) returns 413.
- **Path hygiene:** dot segments and encoded `/` `\` `.` are rejected with 400.
- **Headers:** Helmet (CSP, frame-ancestors none, nosniff, HSTS). CORS is limited to `CORS_ORIGINS`, with credentials. The client's `X-Internal-Token` is stripped, and `X-Request-Id` is generated or propagated.
- **Errors:** the error body is the same shape as every service's: `{ error: { code, message, requestId } }`.

## Configuration

`AUTH_SERVICE_URL`, `TASK_SERVICE_URL`, `REDIS_URL` and `JWT_ACCESS_SECRET` are required. Optional: `CORS_ORIGINS`, `TRUST_PROXY_HOPS` (default 1), `UPSTREAM_TIMEOUT_MS`, `MAX_BODY_BYTES`, `RATE_LIMIT_*`, `AUTH_RATE_LIMIT_*`, `SWAGGER_ENABLED`.

In Kubernetes, the upstream URLs become service DNS names, such as `http://auth-service.taskflow.svc.cluster.local:4001`.

## Tests

`tests/gateway.test.ts` runs the real gateway against stub upstreams and the test Redis. It covers path rewriting, request-ID propagation, internal-route blocking, header stripping, edge auth, the body limit, the credential rate limiter, CORS, 502/504 handling, readiness and metrics label normalisation.
