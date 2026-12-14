# syntax=docker/dockerfile:1.7
# Build context: repository root (needed for npm workspaces).
# Workers hold no database credentials and expose no public port.

FROM node:24-alpine AS base
RUN apk add --no-cache tini
# Tolerate slow or flaky registry connections during builds.
ENV npm_config_fetch_retries=8 npm_config_fetch_retry_mintimeout=10000 npm_config_fetch_retry_maxtimeout=120000 npm_config_fetch_timeout=300000 npm_config_maxsockets=8
WORKDIR /app

FROM base AS manifests
COPY package.json package-lock.json ./
COPY packages/config/package.json packages/config/
COPY packages/shared-types/package.json packages/shared-types/
COPY packages/shared-utils/package.json packages/shared-utils/
COPY services/auth-service/package.json services/auth-service/
COPY services/task-service/package.json services/task-service/
COPY services/worker-service/package.json services/worker-service/
COPY services/api-gateway/package.json services/api-gateway/
COPY services/frontend/package.json services/frontend/

FROM manifests AS build
RUN --mount=type=cache,target=/root/.npm npm ci -w @taskflow/worker-service --include-workspace-root --ignore-scripts --no-audit --no-fund
COPY packages/config packages/config
COPY packages/shared-types packages/shared-types
COPY packages/shared-utils packages/shared-utils
COPY services/worker-service services/worker-service
RUN npm run build -w @taskflow/shared-types -w @taskflow/shared-utils -w @taskflow/worker-service

FROM manifests AS prod-deps
RUN --mount=type=cache,target=/root/.npm npm ci -w @taskflow/worker-service --include-workspace-root --omit=dev --omit=peer --ignore-scripts --no-audit --no-fund

FROM base AS runtime
ENV NODE_ENV=production PORT=4003
COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=prod-deps --chown=node:node /app/package.json ./
COPY --from=build --chown=node:node /app/packages/shared-types/package.json ./packages/shared-types/
COPY --from=build --chown=node:node /app/packages/shared-types/dist ./packages/shared-types/dist
COPY --from=build --chown=node:node /app/packages/shared-utils/package.json ./packages/shared-utils/
COPY --from=build --chown=node:node /app/packages/shared-utils/dist ./packages/shared-utils/dist
COPY --from=build --chown=node:node /app/services/worker-service/package.json ./services/worker-service/
COPY --from=build --chown=node:node /app/services/worker-service/dist ./services/worker-service/dist
WORKDIR /app/services/worker-service
USER node
EXPOSE 4003
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4003)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "dist/main.js"]
