# Runbook: failure recovery

PostgreSQL is the system of record. Every recovery procedure below ends with the database consistent, and the queue is rebuilt from it where needed.

## A worker crashed mid-job

**What happens automatically:** the job's BullMQ lock (30 s) is not renewed. The next stalled check (every 30 s) on a live replica moves the job back to waiting, and a worker picks it up. task-service marks the old attempt `ABANDONED` and starts a new one, and the task completes with exactly one result. Expect about 30–60 s of delay.

**If no worker is running** when the job stalls more than twice, BullMQ fails the job. Within `HEARTBEAT_STALE_MS` (120 s) the reconciler marks the task `FAILED` with `WORKER_LOST`. Start workers, then press **Retry** on the task, or call `POST /api/v1/tasks/:id/retry`.

**Check:**

```sql
SELECT t.id, t.status, a.attempt_number, a.status, a.worker_id, a.error_code
FROM tasks t JOIN task_attempts a ON a.task_id = t.id
WHERE t.updated_at > now() - interval '15 minutes' ORDER BY t.id, a.attempt_number;
```

## Redis restarted or lost data

Redis uses AOF with `everysec`, so a restart loses at most about 1 s of writes.

- Tasks still `PENDING` whose job vanished are re-enqueued by the reconciler after `PENDING_RECONCILE_AFTER_MS` (60 s), with a `REQUEUED` event.
- Outbox rows that failed to publish while Redis was down are retried with backoff (up to 60 s between tries).
- Worker heartbeats repopulate within 5 s. Queue-depth history from before the loss is gone, because it is only a chart cache.

**Check:** `SELECT count(*) FROM outbox_events WHERE published_at IS NULL;` should fall to 0. The gauge `taskflow_outbox_unpublished` reports the same number.

## PostgreSQL restarted

Services fail readiness (`/ready` returns 503) while the database is unavailable, and recover on their own because Prisma reconnects. Workers that report lifecycle changes during the outage retry with backoff (5 tries, up to 8 s apart). If those retries run out, the job attempt fails and BullMQ retries it later.

## task-service restarted

Outbox rows are durable, so publishing resumes on start. Workers already running jobs keep running, and their lifecycle calls are retried until task-service answers.

## A task is stuck in PROCESSING

1. Look at `last_heartbeat_at` on the task. Workers refresh it at least every 10 s.
2. Check the BullMQ job state: `GET /api/v1/queues`, or in Redis, `HGETALL taskflow:<queue>:task_<id>_<seq>`.
3. If no worker owns it, the reconciler resolves it within 120 s. To speed this up, lower `HEARTBEAT_STALE_MS` and restart task-service.

## A task is stuck in PENDING

1. Are workers online for its queue (Queues page, `Workers` column)? If not, scale them up.
2. Is there an unpublished outbox row? Check `SELECT * FROM outbox_events WHERE aggregate_id = '<id>';`. A non-null `last_error` shows why publishing failed.
3. Otherwise the reconciler re-enqueues the task after 60 s.

## Bulk retry of failed tasks

There is no bulk action in Phase 1. Retry tasks through the API, for example:

```bash
for id in $(psql ... -At -c "SELECT id FROM tasks WHERE status='FAILED' AND error_code='WORKER_LOST'"); do
  curl -s -X POST -H "Authorization: Bearer $TOKEN" http://localhost:8080/api/v1/tasks/$id/retry
done
```

## Lost `.env`

The database role passwords live in the PostgreSQL volume, so regenerating `.env` breaks authentication. Restore `.env` from a backup. Failing that, dump the data with the superuser (the `POSTGRES_PASSWORD` from the old `.env` is needed for remote access, but `docker compose exec postgres psql -U taskflow_admin` works through the local socket), reset the role passwords to match the new `.env`:

```sql
ALTER ROLE taskflow_auth PASSWORD '<AUTH_DB_PASSWORD>';
ALTER ROLE taskflow_tasks PASSWORD '<TASK_DB_PASSWORD>';
```

Restart the services afterwards. Changing `JWT_ACCESS_SECRET` signs everyone out but loses no data.
