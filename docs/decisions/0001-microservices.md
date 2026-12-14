# ADR 0001: Split into gateway, auth, task and worker services

Status: accepted

## Context

TaskFlow has three workload profiles with different scaling needs:

- Request/response API traffic: low latency, light CPU.
- Authentication: bcrypt is deliberately CPU-expensive per login.
- Job execution: CPU-heavy and bursty. It should scale with queue depth, not with request rate.

The project also targets Kubernetes in Phase 2, where independent deployments, autoscaling policies and failure isolation are the point.

## Decision

Build five deployables: frontend, api-gateway, auth-service, task-service, worker-service. Each has its own `package.json`, Dockerfile, health and metrics endpoints, and README. They share code only through versioned workspace packages (`shared-types`, `shared-utils`), never by importing another service's source.

Service boundaries follow data ownership. auth-service owns identity. task-service owns the task lifecycle. Workers own nothing durable.

## Consequences

- Workers can scale from 1 to N without scaling the API (verified with `--scale worker-service=3`).
- A crash loop in the workers does not take down login or task browsing.
- Costs: more moving parts locally, cross-service contracts to keep compatible, and network hops (worker to task-service per lifecycle step). The shared Zod contracts in `shared-types` keep those contracts honest at compile time.
- We deliberately did **not** split further (for example, a separate results service or notifications service). Nothing in Phase 1 needed it.
