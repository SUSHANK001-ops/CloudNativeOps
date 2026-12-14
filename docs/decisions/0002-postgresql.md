# ADR 0002: PostgreSQL as the system of record, one database per service

Status: accepted

## Context

Task state, attempts, events and results need transactional updates, row-level locking to serialise concurrent lifecycle calls, and ad-hoc aggregate queries for the dashboard (counts, percentiles, time buckets). Users and refresh tokens need uniqueness constraints and atomic compare-and-set for token rotation.

## Decision

- Use PostgreSQL 16 for both services, accessed with Prisma.
- Locally, run one PostgreSQL instance with two databases, `taskflow_auth` and `taskflow_tasks`. Each is owned by its own login role, and `CONNECT` is revoked from `PUBLIC`.
- Use raw SQL (via Prisma `$queryRaw` with bound parameters) where Prisma's query builder cannot express the query: `FOR UPDATE`, `FOR UPDATE SKIP LOCKED`, advisory locks, `percentile_cont`, `date_bin`, `generate_series`.
- Store result artifacts (PDF, gzip) in `bytea`, capped at 10 MB per result.

## Consequences

- One transaction covers the task row, its event, and its outbox row. This is the basis of ADR 0007.
- Ownership boundaries are enforced by the database: task-service credentials cannot open `taskflow_auth`.
- Moving to Amazon RDS in Phase 2 is a connection-string change. Each database can later become its own instance.
- `bytea` artifacts keep Phase 1 self-contained, but they bloat the database and backups. Phase 2 should move artifacts to S3 and keep only metadata plus a key in `task_results`.
