# ADR 0007: Transactional outbox plus reconciler for DB/queue consistency

Status: accepted

## Context

Creating a task writes to PostgreSQL and publishes to Redis. These two systems cannot share a transaction. The naive orders both fail:

- Write the DB, then publish: a crash between the two leaves a `PENDING` task that never runs.
- Publish, then write the DB: a worker may receive a job for a task that does not exist yet, or a DB failure leaves an orphan job.

## Decision

**Transactional outbox.** The task row, its `CREATED` event, and an `outbox_events` row are inserted in one transaction. A relay inside task-service publishes outbox rows:

1. `SELECT id FROM outbox_events WHERE published_at IS NULL AND available_at <= now() ORDER BY created_at LIMIT 50 FOR UPDATE SKIP LOCKED`
2. `queue.add(..., { jobId: task_<taskId>_<enqueueSequence> })`
3. Mark the row published and add an `ENQUEUED` event, in the same transaction that holds the row lock.

The relay runs every 500 ms and is also triggered immediately after a write, so typical publish latency is a few milliseconds. `SKIP LOCKED` lets several task-service replicas relay concurrently without contention. If publishing fails, the row gets exponential `available_at` backoff (1 s up to 60 s).

**Reconciler.** Every 30 s, one replica holds a transaction-scoped advisory lock (`pg_try_advisory_xact_lock`) and repairs drift the outbox cannot see:

- A `PENDING` task with no unpublished outbox rows, older than 60 s, whose BullMQ job is missing, completed or failed: write a new outbox row with `enqueue_sequence + 1` (`REQUEUED`). This covers Redis data loss.
- A `PROCESSING` task with no heartbeat for 120 s, whose job is not waiting, delayed or active: mark it `FAILED` with `WORKER_LOST` and abandon the attempt. This covers BullMQ exhausting stalled retries while workers were down.

## Consistency model

- PostgreSQL is the source of truth. Redis holds a derived, rebuildable view (the queue).
- Delivery is **at least once**. A crash after step 2 but before step 3 republishes the row. Because the job ID is deterministic, BullMQ ignores the duplicate add, so the effect is one job per enqueue sequence.
- Execution is made effectively once by fencing (ADR 0008).
- The task status seen through the API is eventually consistent with the queue, typically within milliseconds, and bounded by the reconciler interval for rare failure cases.

## Consequences

- Correctness does not depend on Redis durability.
- Costs: an extra table, a background loop, and up to 60 s before a lost job is re-enqueued. Tested in `services/task-service/tests` (republish idempotency, Redis flush recovery, worker-lost detection).
