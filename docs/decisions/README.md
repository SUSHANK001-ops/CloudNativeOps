# Architecture Decision Records

Each record states the context, the decision, and its consequences, including the costs we accepted.

| ADR | Decision |
|---|---|
| [0001](0001-microservices.md) | Split into gateway, auth, task and worker services |
| [0002](0002-postgresql.md) | PostgreSQL as the system of record, one database per service |
| [0003](0003-redis-bullmq.md) | Redis with BullMQ for the job queue |
| [0004](0004-separate-workers.md) | Workers as a separate, stateless, credential-free deployment |
| [0005](0005-docker-compose.md) | Docker Compose for the local environment |
| [0006](0006-api-gateway.md) | A thin Express API gateway as the only public backend |
| [0007](0007-db-queue-consistency.md) | Transactional outbox plus reconciler for DB/queue consistency |
| [0008](0008-duplicate-jobs.md) | Idempotency keys, deterministic job IDs and attempt fencing against duplicates |
| [0009](0009-auth-tokens.md) | Short-lived JWTs plus rotating, hashed refresh tokens in HttpOnly cookies |
