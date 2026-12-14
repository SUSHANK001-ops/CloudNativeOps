# Runbook: scaling workers

Workers are stateless. They have no published ports and no fixed container name, so Compose can run any number of replicas.

```bash
docker compose up -d --scale worker-service=3
docker compose ps worker-service
```

Or set `WORKER_REPLICAS=3` in `.env` so that a plain `docker compose up -d` starts three.

## Capacity

The job slots available at once equal `replicas × WORKER_CONCURRENCY × 2 queues`. The defaults are 3 × 2 × 2 = 12. Each replica is limited to 1 CPU and 512 MB in Compose.

- CPU benchmarks and PDF rendering run on the `compute` queue. A benchmark occupies one core in its worker thread, so `WORKER_CONCURRENCY` above the number of cores per replica adds queueing, not throughput.
- CSV and compression jobs run on `standard` and are mostly short.
- To dedicate replicas to one queue, run a second worker service with `WORKER_QUEUES=compute`.

## Verify

1. Open **Workers** in the UI, or call `GET /api/v1/workers`. Each replica appears within 5 s with status `idle` or `busy`.
2. Submit a burst of work (for example, 18 benchmark tasks from the resilience script). Then check the attempt spread:
   ```sql
   SELECT worker_id, count(*) FROM task_attempts WHERE started_at > now() - interval '10 minutes' GROUP BY 1;
   ```
3. Each task should show `attemptCount = 1`. Duplicate execution would show up as extra attempts.

## Scaling down

`docker compose up -d --scale worker-service=1` sends SIGTERM to the removed replicas. Each one:

1. Publishes `draining` (shown in the UI) and stops taking new jobs.
2. Waits up to 25 s for active jobs to finish.
3. Aborts anything still running, publishes `stopped`, and exits with code 0.

Jobs aborted at step 3 have their locks expire and are reclaimed by a remaining replica within about 60 s. The stopped worker stays visible for 10 minutes, then disappears from the list.

## Autoscaling (Phase 2)

Use `taskflow_queue_jobs{state="waiting"}` (from task-service) as the KEDA or HPA external metric. Workers expose `taskflow_worker_active_jobs` and `taskflow_job_duration_seconds` for capacity planning.
