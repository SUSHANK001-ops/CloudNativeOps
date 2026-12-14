# ADR 0006: A thin Express API gateway as the only public backend

Status: accepted

## Context

The frontend needs one stable API origin. Internal services should not be reachable from outside, and cross-cutting concerns should be handled once: authentication at the edge, rate limiting, timeouts, CORS, security headers, request IDs and body-size limits. An off-the-shelf gateway (Kong, Envoy, NGINX) could do most of this, but in Phase 2 an ingress controller will handle TLS and coarse routing anyway.

## Decision

A small Express gateway built on `http-proxy-middleware`:

- An explicit route table (`src/routes-table.ts`). Unknown prefixes return 404, and `/internal` is never routed.
- JWT verification on all routes except register, login, refresh and logout.
- Rate limits stored in Redis so that they hold across replicas: 600 requests/min/IP globally, and 20 failed credential attempts per 15 min/IP (successful attempts are not counted).
- A 15 s upstream timeout returns `504 UPSTREAM_TIMEOUT`. An unreachable upstream returns `502 UPSTREAM_UNAVAILABLE`.
- Requests are rejected when `Content-Length` exceeds 3 MB, or when the path contains dot segments or encoded slashes.
- The gateway strips any client `X-Internal-Token` header.
- It records per-minute API latency aggregates in Redis for the Metrics page, and serves Swagger UI at `/api/docs`.
- Upstream URLs come from environment variables, which become Kubernetes service DNS names later.

## Consequences

- The gateway has no business logic and no database. It scales horizontally.
- Services still verify JWTs themselves (defence in depth), so a misrouted request is not trusted just because it is internal.
- The rate limiter fails open if Redis is unavailable (`passOnStoreError`), which favours availability over strict limiting.
