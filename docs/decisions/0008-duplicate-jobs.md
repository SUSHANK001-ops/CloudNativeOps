# ADR 0008: Idempotency keys, deterministic job IDs and attempt fencing against duplicates

Status: accepted

## Context

Duplicates can enter at four points:

1. A client retries `POST /tasks` after a timeout.
2. The outbox republishes a row (ADR 0007).
3. BullMQ redelivers a job after a lock expires, while the original worker may still be running (for example after a long GC pause or a network partition).
4. A worker retries an HTTP lifecycle call whose first response was lost.

## Decision

| Layer | Mechanism |
|---|---|
| Client → API | Optional `Idempotency-Key` header. `UNIQUE (user_id, idempotency_key)` plus a SHA-256 hash of the canonical request. Same key and same body returns the original task (`200`, `Idempotent-Replayed: true`). Same key with a different body returns `409 IDEMPOTENCY_KEY_REUSED`. Concurrent duplicates race on the unique constraint, and the loser returns the winner's task. The UI generates one key per dialog session. |
| Outbox → queue | Deterministic job ID `task_<taskId>_<enqueueSequence>`. A manual retry or a reconciler requeue increments the sequence, so stale jobs are recognised. |
| Queue → worker | `start` locks the task row (`SELECT ... FOR UPDATE`). It returns `proceed: false` if the job ID is not the current sequence, or if the task is `COMPLETED`/`CANCELLED`/`FAILED`. The worker then acknowledges without doing work. |
| Concurrent workers | Each `start` creates a new attempt and stores it as `tasks.current_attempt_id`. A reclaimed job closes the previous attempt as `ABANDONED`. `progress`, `complete` and `fail` must carry the current attempt ID, otherwise they get `409 STALE_ATTEMPT`. This is a fencing token. |
| Results | `task_results.task_id` is `UNIQUE`, and the result is inserted only in the transaction that moves the task to `COMPLETED`. A retry can never overwrite or add a second result. |
| Worker → task-service retries | `complete` with the attempt that already completed the task returns `204` without writing. A duplicate `fail` for an already-failed attempt is ignored. |

## Consequences

- At-least-once delivery from the queue becomes effectively-once state changes and results.
- A superseded worker may waste CPU finishing work that will be discarded. A rejected progress report aborts it early, at the next 500 ms throttle window.
- The guarantees are covered by tests: concurrent idempotent submission, stale attempt rejection, superseded job sequence, duplicate complete/fail calls, and a worker killed mid-job.
