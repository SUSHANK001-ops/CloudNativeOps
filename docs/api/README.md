# TaskFlow API

The OpenAPI 3.1 specification is [`services/api-gateway/openapi/openapi.yaml`](../../services/api-gateway/openapi/openapi.yaml). When the stack is running, it is browsable at <http://localhost:8080/api/docs> and downloadable at `/api/openapi.json`.

Base URL: `http://localhost:8080/api/v1`, or `http://localhost:3000/api/v1` through the UI's origin.

## Conventions

- **Auth:** `Authorization: Bearer <accessToken>`. Refresh with `POST /auth/refresh`, which uses the `tf_refresh` HttpOnly cookie set by login or register.
- **Errors:** `{"error":{"code":"VALIDATION_FAILED","message":"...","requestId":"...","details":[{"path":"input.size","message":"..."}]}}`.
- **Request IDs:** every response carries `X-Request-Id`. Send your own (8–128 chars, `[A-Za-z0-9._:-]`) to correlate logs.
- **Ownership:** other users' tasks return `404`, never `403`.
- **Pagination:** `?page=1&pageSize=25` (maximum 100). Responses include `pagination: {page, pageSize, total, totalPages}`.

| Code | HTTP | Meaning |
|---|---|---|
| `VALIDATION_FAILED` | 400 | Body or query failed validation (`details` lists fields) |
| `UNAUTHENTICATED` / `TOKEN_EXPIRED` | 401 | Missing, invalid or expired access token |
| `INVALID_CREDENTIALS` | 401 | Login failed |
| `REFRESH_TOKEN_INVALID` / `REFRESH_TOKEN_REUSED` | 401 | Refresh cookie missing, expired, revoked, or replayed |
| `FORBIDDEN` | 403 | Role not allowed (for example, `scope=all` without ADMIN) |
| `NOT_FOUND` / `RESULT_NOT_AVAILABLE` | 404 | |
| `EMAIL_TAKEN`, `INVALID_TRANSITION`, `IDEMPOTENCY_KEY_REUSED` | 409 | |
| `PAYLOAD_TOO_LARGE` | 413 | |
| `RATE_LIMITED` | 429 | |
| `UPSTREAM_UNAVAILABLE` / `UPSTREAM_TIMEOUT` | 502 / 504 | Gateway could not reach a service |

## Walkthrough with curl

```bash
API=http://localhost:8080/api/v1
# Register (stores the refresh cookie in cookies.txt)
TOKEN=$(curl -s -c cookies.txt -H 'content-type: application/json' \
  -d '{"email":"dev@example.test","password":"dev-password-1","displayName":"Dev"}' \
  $API/auth/register | jq -r .accessToken)

# Submit a CSV job idempotently
TASK=$(curl -s -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -H 'idempotency-key: demo-1' \
  -d '{"type":"CSV_PROCESSING","name":"demo","input":{"csv":"a,b\n1,2\n3,"}}' \
  $API/tasks | jq -r .id)

# Poll
curl -s -H "authorization: Bearer $TOKEN" $API/tasks/$TASK | jq '{status,progress,attemptCount}'

# Result, attempts, events
curl -s -H "authorization: Bearer $TOKEN" $API/tasks/$TASK/result | jq .summary
curl -s -H "authorization: Bearer $TOKEN" $API/tasks/$TASK/attempts | jq
curl -s -H "authorization: Bearer $TOKEN" $API/tasks/$TASK/events | jq '.data[].type'

# Download the artifact (PDF / gzip / JSON report)
curl -s -OJ -H "authorization: Bearer $TOKEN" $API/tasks/$TASK/result/download

# Refresh the access token (rotates the cookie)
curl -s -b cookies.txt -c cookies.txt -X POST $API/auth/refresh | jq -r .accessToken
```

## Task input reference

| Type | Input | Limits |
|---|---|---|
| `CSV_PROCESSING` | `csv` (string), `delimiter` (`,` `;` tab `\|`), `hasHeader` (bool), `schema?` `[{name, type: string\|number\|integer\|boolean\|date, required}]` | 1 MB, 50,000 rows, 100 columns |
| `PDF_REPORT` | `title`, `description?`, `columns[]`, `rows[][]` (string, number or null; width must match `columns`), `summary?` `[{label, value}]` | 12 columns, 1,000 rows, cells ≤ 200 chars |
| `DATA_COMPRESSION` | `content`, `contentType` (`text/plain`\|`application/json`), `level` 1–9 | 2 MB |
| `CPU_BENCHMARK` | `algorithm` (`prime-sieve`\|`sha256-chain`\|`matrix-multiply`), `size`, `iterations` 1–10, `failFirstAttempts` 0–5 | sizes: 1e3–2e7 / 1e3–5e6 / 8–400; 60 s, 256 MB |

`failFirstAttempts` is fault injection for exercising retries. It is accepted only when task-service runs with `ALLOW_FAULT_INJECTION=true`.

## Internal API (not public)

Workers call task-service directly at `http://task-service:4002/internal/tasks/:id/{start|progress|complete|fail}` with `X-Internal-Token`. The contract types are in `packages/shared-types/src/queue.ts`. The gateway does not route these paths.
