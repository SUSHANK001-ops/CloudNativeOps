# syntax=docker/dockerfile:1.7
# One-shot job that applies each service's Prisma migrations to its own
# database using that service's own database role. Build context: repo root.

FROM node:24-alpine
RUN apk add --no-cache openssl tini
# Tolerate slow or flaky registry connections during builds.
ENV npm_config_fetch_retries=8 npm_config_fetch_retry_mintimeout=10000 npm_config_fetch_retry_maxtimeout=120000 npm_config_fetch_timeout=300000 npm_config_maxsockets=8
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/config/package.json packages/config/
COPY packages/shared-types/package.json packages/shared-types/
COPY packages/shared-utils/package.json packages/shared-utils/
COPY services/auth-service/package.json services/auth-service/
COPY services/task-service/package.json services/task-service/
COPY services/worker-service/package.json services/worker-service/
COPY services/api-gateway/package.json services/api-gateway/
COPY services/frontend/package.json services/frontend/
# Only the Prisma CLI and its engines are needed.
RUN --mount=type=cache,target=/root/.npm npm ci -w @taskflow/auth-service --include-workspace-root=false --no-audit --no-fund \
 && chown -R node:node /app/node_modules
COPY services/auth-service/prisma services/auth-service/prisma
COPY services/task-service/prisma services/task-service/prisma
COPY --chmod=755 scripts/migrations/run-migrations.sh /usr/local/bin/run-migrations
USER node
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["run-migrations"]
