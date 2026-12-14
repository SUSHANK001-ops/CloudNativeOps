# ADR 0004: Workers as a separate, stateless, credential-free deployment

Status: accepted

## Context

Workers execute user-supplied input (CSV text, report data, content to compress, benchmark parameters). They are the component most likely to be pushed to resource limits, and the one we most want to scale horizontally.

## Decision

- worker-service is its own image and deployment. It has no published port and no fixed container name, so `docker compose up --scale worker-service=N` works.
- Workers hold **no database credentials**. They report every lifecycle step to task-service's internal API (`/internal/tasks/:id/{start,progress,complete,fail}`), which is protected by a shared service token and is not routed by the gateway.
- Workers keep no local state. Counters in the heartbeat are per process and reported as such.
- CPU-bound work runs in a `worker_thread` with a wall-clock limit (60 s) and V8 heap limits (256 MB old generation). The event loop therefore stays free to renew BullMQ locks and send heartbeats.
- No processor executes user code or shell commands. Inputs are validated with the same Zod schemas as the API.
- On SIGTERM a worker publishes `draining`, stops taking jobs, and waits up to 25 s for active jobs. Only after that deadline are jobs aborted. Abandoned jobs are recovered by BullMQ stall detection on another replica.

## Consequences

- The task state machine is enforced in one place (task-service). A compromised worker can only report results for tasks it was handed, and cannot read other data.
- Each lifecycle step costs an HTTP round trip. Progress reports are throttled to one per 500 ms, plus one keep-alive every 10 s.
- task-service availability becomes a dependency of job execution. The worker's client retries 5xx and network errors with backoff, and every internal endpoint is idempotent.
