# ADR 0003: Redis with BullMQ for the job queue

Status: accepted

## Context

We need a queue with at-least-once delivery, per-job retries with backoff, visibility of waiting, active and delayed jobs, detection of jobs whose consumer died, and safe concurrent consumers. The alternatives considered:

- **PostgreSQL as a queue** (`SKIP LOCKED` polling): fewer components, but we would have to build retries, delays, stall detection and metrics ourselves.
- **RabbitMQ / SQS**: strong choices, but heavier locally. SQS would also tie local development to AWS.
- **BullMQ on Redis**: mature Node.js library with all of the above built in. Redis is also useful for rate limiting and heartbeats.

## Decision

Use BullMQ 5 on Redis 7. There are two queues, `standard` (CSV, compression) and `compute` (PDF, benchmark), so heavy jobs cannot starve light ones. Redis runs with AOF persistence (`appendfsync everysec`) and `maxmemory-policy noeviction`. Job payloads contain IDs only.

## Consequences

- BullMQ provides exponential backoff, `UnrecoverableError` for permanent failures, lock renewal and stalled-job recovery (lock 30 s, check every 30 s, `maxStalledCount` 2).
- Redis is not the system of record. If Redis loses data (up to about 1 s with AOF every-second), the reconciler re-enqueues `PENDING` tasks from PostgreSQL (ADR 0007).
- `noeviction` means Redis rejects writes rather than silently dropping queue data when memory is full. The outbox then retries publishing.
- BullMQ keeps a bounded history of finished jobs (1 h / 1,000 completed, 24 h / 5,000 failed). Long-term history comes from PostgreSQL.
- Phase 2 can use Amazon ElastiCache for Redis with the same client code.
