# syntax=docker/dockerfile:1.7
# Build context: repository root (the frontend imports @taskflow/shared-types from source).

FROM node:24-alpine AS build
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
RUN --mount=type=cache,target=/root/.npm npm ci -w @taskflow/frontend --include-workspace-root=false --no-audit --no-fund
COPY packages/config packages/config
COPY packages/shared-types packages/shared-types
COPY services/frontend services/frontend
RUN npm run build -w @taskflow/frontend
# Hash of the inline theme script in index.html, allowed by the CSP.
RUN node -e "const h=require('fs').readFileSync('services/frontend/dist/index.html','utf8').match(/<script>([\s\S]*?)<\/script>/)[1];process.stdout.write(require('crypto').createHash('sha256').update(h).digest('base64'))" > /tmp/csp-hash

FROM nginxinc/nginx-unprivileged:1.27-alpine AS runtime
COPY --from=build /tmp/csp-hash /tmp/csp-hash
COPY services/frontend/nginx.conf /tmp/nginx.conf.template
USER root
RUN sed "s|\${CSP_THEME_HASH}|$(cat /tmp/csp-hash)|" /tmp/nginx.conf.template > /etc/nginx/nginx.conf && rm /tmp/nginx.conf.template /tmp/csp-hash
USER 101
COPY --from=build --chown=101:101 /app/services/frontend/dist /usr/share/nginx/html
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=3 CMD wget -qO- http://127.0.0.1:8080/healthz >/dev/null || exit 1
