# Runbook: local deployment

## Prerequisites

- Docker Engine 24+ with Compose v2 (tested with Docker 29.9 / Compose 5.6 on Docker Desktop for Windows)
- Node.js 22.12+ (only for `npm run env:generate` and the test scripts)
- Free loopback ports 3000 and 8080 (change them with `FRONTEND_PORT` / `GATEWAY_PORT` in `.env`)

## First start

```bash
npm run env:generate          # writes .env with random secrets (refuses to overwrite)
docker compose build          # builds 6 images
docker compose up -d          # postgres, redis -> migrations -> services -> gateway -> frontend
docker compose ps             # wait until every service shows (healthy)
```

Startup order is enforced by Compose health checks:

1. `postgres` and `redis` become healthy. On first start, `scripts/postgres-init` creates both roles and both databases.
2. `database-migrations` runs `prisma migrate deploy` for each database and exits with code 0.
3. `auth-service` and `task-service` start after the migrations finish, and `worker-service` starts after task-service is healthy.
4. `api-gateway` starts after its upstreams are healthy, and `frontend` starts after the gateway.

Then open:

- UI: <http://localhost:3000>
- API docs: <http://localhost:8080/api/docs>
- Gateway readiness: <http://localhost:8080/ready>

To get an administrator account, set `BOOTSTRAP_ADMIN_EMAIL` and `BOOTSTRAP_ADMIN_PASSWORD` in `.env` before the first `up`, or restart auth-service after setting them. An existing account is never modified.

## Verify

```bash
npm run test:smoke            # end-to-end: register, submit 4 job types, validate results and DB rows
npm run test:stack            # black-box integration tests through the gateway
```

## Day-to-day commands

| Task | Command |
|---|---|
| Follow logs | `docker compose logs -f api-gateway task-service worker-service` |
| One service's logs as JSON lines | `docker compose logs --no-log-prefix task-service` |
| Restart a service | `docker compose restart task-service` |
| Rebuild after code change | `docker compose up -d --build task-service` |
| Scale workers | `docker compose up -d --scale worker-service=3` |
| Open psql (task DB) | `docker compose exec postgres sh -c 'psql -U "$POSTGRES_USER" -d taskflow_tasks'` |
| Redis CLI | `docker compose exec redis sh -c 'redis-cli -a "$REDIS_PASSWORD" --no-auth-warning'` |
| Stop, keep data | `docker compose down` |
| Stop and delete all data | `docker compose down -v` (destroys both databases and the queue) |

## Hot-reload development

```bash
docker compose -f docker-compose.yml -f docker-compose.dev.yml up --build
npm run dev -w @taskflow/frontend     # Vite on :5173, proxies /api to :8080
```

The dev override runs the Node services with `tsx watch` on bind-mounted source and publishes PostgreSQL on `127.0.0.1:55432` and Redis on `127.0.0.1:56379`.

## Backups (local)

```bash
docker compose exec -T postgres sh -c 'pg_dumpall -U "$POSTGRES_USER"' > backup-$(date +%Y%m%d).sql
```

Take a backup before `down -v`, or before changing `.env` secrets. The database role passwords are set only on the first initialisation of the volume. If you regenerate `.env`, the existing volume keeps the old passwords: either restore the old `.env` or delete the volume.
