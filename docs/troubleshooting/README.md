# Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| `docker compose up` fails with `run "npm run env:generate" to create .env` | `.env` missing | `npm run env:generate` |
| `failed to connect to the docker API at npipe:////./pipe/dockerDesktopLinuxEngine` | Docker Desktop not running | Start Docker Desktop and wait until `docker info` succeeds |
| Build fails with `npm error code ETIMEDOUT` / `ECONNRESET` | Slow or unreliable connection to registry.npmjs.org | Re-run `docker compose build <service>`. The Dockerfiles already set long npm fetch timeouts and 8 retries, and the BuildKit npm cache mount keeps already-downloaded packages. |
| Image pull fails with `TLS handshake timeout` | Docker Hub unreachable | Retry `docker pull postgres:16-alpine` (and `redis:7.4-alpine`, `node:24-alpine`, `nginxinc/nginx-unprivileged:1.27-alpine`) |
| `database-migrations` exits 1 with `P1000 Authentication failed` | `.env` was regenerated after the PostgreSQL volume was created | Restore the old `.env`, or reset the role passwords (see failure-recovery.md), or delete the volume with `docker compose down -v` (destroys data) |
| `bind: address already in use` on 3000 or 8080 | Another process holds the port | Set `FRONTEND_PORT` / `GATEWAY_PORT` in `.env` |
| UI says "Could not reach the server" on login | Gateway not healthy yet | `docker compose ps`, then `docker compose logs api-gateway` |
| Signed out after every reload over plain HTTP from another host | `SameSite=Strict` cookie path or host mismatch | Use `http://localhost:3000` (not the gateway port) so that the UI and API share one origin |
| `401 TOKEN_EXPIRED` in API scripts | Access tokens last 15 minutes | Call `POST /api/v1/auth/refresh` with the cookie, or log in again |
| `429 RATE_LIMITED` on login | 20 failed attempts per 15 min per IP | Wait 15 minutes, or `docker compose restart redis` locally (this also clears the rate-limit counters) |
| `429` during load tests | Global limit of 600 requests/min/IP | Raise `RATE_LIMIT_MAX` in `.env` and recreate the gateway |
| Tasks stay `PENDING` | No workers, or the outbox cannot publish | Workers page: are replicas online? `docker compose logs task-service \| grep -i outbox` |
| Worker shown as `unresponsive` | No heartbeat for 15 s: container killed, or Redis unreachable | `docker compose ps worker-service`. Unresponsive entries disappear 10 minutes after the last heartbeat. |
| `400 Fault injection is disabled` | `ALLOW_FAULT_INJECTION=false` | Expected in shared environments. Set it to `true` only for local resilience testing. |
| Benchmark fails with `EXECUTION_LIMIT_EXCEEDED` | Work exceeded 60 s on this CPU | Reduce `size` or `iterations`. The limit is deliberate. |
| `413 PAYLOAD_TOO_LARGE` | Body over 3 MB at the gateway, or over the per-type input limits | CSV 1 MB, compression 2 MB, PDF 1,000 rows |
| Service integration tests fail with `ECONNREFUSED 127.0.0.1:55433` | Test infrastructure not running | `npm run test:infra:up` |

## Reading logs

All services log JSON. To follow one request across services, filter by its ID (every response carries `X-Request-Id`):

```bash
docker compose logs --no-log-prefix api-gateway auth-service task-service | grep '<request-id>'
```

Worker logs carry `taskId`, `jobId` and `bullAttempt`:

```bash
docker compose logs --no-log-prefix worker-service | grep '<task-id>'
```

## Inspecting state

```bash
# Internal endpoints of any service, from inside its container
docker compose exec task-service node -e "fetch('http://127.0.0.1:4002/ready').then(r=>r.text()).then(console.log)"
docker compose exec worker-service node -e "fetch('http://127.0.0.1:4003/status').then(r=>r.text()).then(console.log)"
```
