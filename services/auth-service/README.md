# auth-service

Identity and sessions for TaskFlow. Internal port `4001`. It is reachable only through the API gateway (`/api/v1/auth/*`, `/api/v1/users/*`).

## Responsibilities

- Registration and login (bcrypt cost 12, constant-time path for unknown emails)
- HS256 access tokens (15 min, `iss=taskflow-auth`, `aud=taskflow-api`)
- Refresh tokens: random 48 bytes in an HttpOnly `SameSite=Strict` cookie. Stored as SHA-256 hashes, rotated on every use, with replay detection that revokes the session family
- Logout, logout-all, session list, profile update, password change (revokes all sessions)
- Roles `USER` and `ADMIN`. Admins can list users and change roles
- Optional bootstrap administrator from `BOOTSTRAP_ADMIN_EMAIL` / `BOOTSTRAP_ADMIN_PASSWORD`

## Endpoints

| Method | Path | Auth |
|---|---|---|
| POST | `/v1/auth/register`, `/v1/auth/login` | none |
| POST | `/v1/auth/refresh`, `/v1/auth/logout` | refresh cookie |
| POST | `/v1/auth/logout-all` | bearer |
| GET | `/v1/auth/sessions` | bearer |
| GET, PATCH | `/v1/users/me` | bearer |
| POST | `/v1/users/me/password` | bearer |
| GET | `/v1/users` | bearer, ADMIN |
| PATCH | `/v1/users/:id/role` | bearer, ADMIN |
| GET | `/health`, `/ready` (database check), `/metrics` | none (internal) |

## Configuration

| Variable | Default | Notes |
|---|---|---|
| `DATABASE_URL` | required | `taskflow_auth` database, role `taskflow_auth` |
| `JWT_ACCESS_SECRET` | required | at least 32 chars, shared with gateway and task-service |
| `ACCESS_TOKEN_TTL_SECONDS` | `900` | |
| `REFRESH_TOKEN_TTL_DAYS` | `7` | |
| `BCRYPT_COST` | `12` | tests use 4 |
| `COOKIE_SECURE` | `false` | set `true` behind HTTPS |
| `COOKIE_PATH` | `/api/v1/auth` | public path prefix of the auth routes |

## Development

```bash
npm run prisma:generate -w @taskflow/auth-service
npm run dev -w @taskflow/auth-service      # needs DATABASE_URL etc. in the environment
npm run test:infra:up && npm test -w @taskflow/auth-service
```

Tests (`tests/auth.test.ts`) run against a real PostgreSQL with the real migrations applied.
