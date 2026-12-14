import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Request } from 'express';
import { createProxyMiddleware, type RequestHandler } from 'http-proxy-middleware';
import { ERROR_CODES, INTERNAL_TOKEN_HEADER } from '@taskflow/shared-types';
import { REQUEST_ID_HEADER, type Logger } from '@taskflow/shared-utils';
import type { RouteEntry } from './routes-table';
import type { promClient } from '@taskflow/shared-utils';

export function createUpstreamProxy(options: {
  target: string;
  routes: RouteEntry[];
  timeoutMs: number;
  logger: Logger;
  upstreamErrors: promClient.Counter<'upstream' | 'reason'>;
  upstreamName: string;
}): RequestHandler<Request, ServerResponse> {
  const prefixes = options.routes.map((r) => r.prefix);
  return createProxyMiddleware<Request, ServerResponse>({
    target: options.target,
    changeOrigin: true,
    xfwd: true,
    proxyTimeout: options.timeoutMs,
    pathFilter: (path) => prefixes.some((p) => path === p || path.startsWith(`${p}/`)),
    pathRewrite: (path) => {
      const route = options.routes.find((r) => path === r.prefix || path.startsWith(`${r.prefix}/`) || path.startsWith(`${r.prefix}?`));
      return route ? route.rewriteTo + path.slice(route.prefix.length) : path;
    },
    on: {
      proxyReq: (proxyReq, req) => {
        // Clients must never be able to impersonate an internal caller.
        proxyReq.removeHeader(INTERNAL_TOKEN_HEADER);
        proxyReq.setHeader(REQUEST_ID_HEADER, (req as Request).requestId);
        (req as Request & { proxyStartedAt?: number }).proxyStartedAt = Date.now();
      },
      error: (err, req, res) => {
        // On proxyTimeout the request is aborted and surfaces as a reset, so detect it by elapsed time.
        const started = (req as Request & { proxyStartedAt?: number }).proxyStartedAt;
        const timedOut =
          /timeout|ETIMEDOUT/i.test((err as NodeJS.ErrnoException).code ?? err.message) ||
          (started !== undefined && Date.now() - started >= options.timeoutMs - 50);
        options.upstreamErrors.inc({ upstream: options.upstreamName, reason: timedOut ? 'timeout' : 'unavailable' });
        options.logger.warn({ err: err.message, upstream: options.upstreamName, requestId: (req as Request).requestId }, 'Upstream request failed');
        const response = res as ServerResponse<IncomingMessage>;
        if (!('writeHead' in response) || response.headersSent) {
          response.end?.();
          return;
        }
        response.writeHead(timedOut ? 504 : 502, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({
            error: {
              code: timedOut ? ERROR_CODES.UPSTREAM_TIMEOUT : ERROR_CODES.UPSTREAM_UNAVAILABLE,
              message: timedOut ? 'The upstream service did not respond in time' : 'The upstream service is unavailable',
              requestId: (req as Request).requestId,
            },
          }),
        );
      },
    },
  });
}
