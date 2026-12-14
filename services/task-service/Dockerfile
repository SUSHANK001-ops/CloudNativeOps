# syntax=docker/dockerfile:1.7
# Build context: repository root (needed for npm workspaces).

FROM node:24-alpine AS base
RUN apk add --no-cache openssl tini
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
RUN --mount=type=cache,target=/root/.npm npm ci -w @taskflow/task-service --include-workspace-root --no-audit --no-fund
COPY packages/config packages/config
COPY packages/shared-types packages/shared-types
COPY packages/shared-utils packages/shared-utils
COPY services/task-service services/task-service
RUN npm run build -w @taskflow/shared-types -w @taskflow/shared-utils \
 && npx --workspace @taskflow/task-service prisma generate \
 && npm run build -w @taskflow/task-service

FROM manifests AS prod-deps
RUN --mount=type=cache,target=/root/.npm npm ci -w @taskflow/task-service --include-workspace-root --omit=dev --omit=peer --ignore-scripts --no-audit --no-fund \
 # @prisma/client declares the Prisma CLI and TypeScript as peer dependencies, which npm
 # installs even with --omit=peer. The runtime needs only the generated client, so remove them.
 && rm -rf node_modules/prisma node_modules/@prisma/engines node_modules/@prisma/config node_modules/@prisma/fetch-engine node_modules/@prisma/get-platform node_modules/typescript node_modules/effect node_modules/fast-check node_modules/c12 node_modules/jiti

FROM base AS runtime
ENV NODE_ENV=production PORT=4002
COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=prod-deps --chown=node:node /app/package.json ./
COPY --from=build --chown=node:node /app/packages/shared-types/package.json ./packages/shared-types/
COPY --from=build --chown=node:node /app/packages/shared-types/dist ./packages/shared-types/dist
COPY --from=build --chown=node:node /app/packages/shared-utils/package.json ./packages/shared-utils/
COPY --from=build --chown=node:node /app/packages/shared-utils/dist ./packages/shared-utils/dist
COPY --from=build --chown=node:node /app/services/task-service/package.json ./services/task-service/
COPY --from=build --chown=node:node /app/services/task-service/dist ./services/task-service/dist
COPY --from=build --chown=node:node /app/services/task-service/generated ./services/task-service/generated
WORKDIR /app/services/task-service
USER node
EXPOSE 4002
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4002)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "dist/main.js"]
