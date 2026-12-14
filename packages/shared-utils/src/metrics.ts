import client, { Registry } from 'prom-client';
import type { NextFunction, Request, Response } from 'express';

export interface ServiceMetrics {
  registry: Registry;
  httpRequestDuration: client.Histogram<'method' | 'route' | 'status_code'>;
  httpRequestsTotal: client.Counter<'method' | 'route' | 'status_code'>;
  httpErrorsTotal: client.Counter<'method' | 'route' | 'status_code'>;
}

/**
 * Creates a per-service registry with default process metrics and the
 * standard HTTP RED metrics. All metric names use the `taskflow_` prefix.
 */
export function createServiceMetrics(service: string): ServiceMetrics {
  const registry = new Registry();
  registry.setDefaultLabels({ service });
  client.collectDefaultMetrics({ register: registry, prefix: 'taskflow_' });

  const httpRequestDuration = new client.Histogram({
    name: 'taskflow_http_request_duration_seconds',
    help: 'HTTP request duration in seconds',
    labelNames: ['method', 'route', 'status_code'] as const,
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
    registers: [registry],
  });
  const httpRequestsTotal = new client.Counter({
    name: 'taskflow_http_requests_total',
    help: 'Total HTTP requests',
    labelNames: ['method', 'route', 'status_code'] as const,
    registers: [registry],
  });
  const httpErrorsTotal = new client.Counter({
    name: 'taskflow_http_errors_total',
    help: 'HTTP responses with status >= 500',
    labelNames: ['method', 'route', 'status_code'] as const,
    registers: [registry],
  });
  return { registry, httpRequestDuration, httpRequestsTotal, httpErrorsTotal };
}

/**
 * Resolves a low-cardinality route label. Express sets req.route only for
 * matched handlers. Otherwise the caller-provided resolver or "unmatched" is used.
 */
function routeLabel(req: Request, fallback?: (req: Request) => string): string {
  const route = (req as Request & { route?: { path?: string } }).route?.path;
  if (route) return `${req.baseUrl}${typeof route === 'string' ? route : ''}`;
  return fallback ? fallback(req) : 'unmatched';
}

export function httpMetricsMiddleware(metrics: ServiceMetrics, fallbackRoute?: (req: Request) => string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (req.path === '/metrics' || req.path === '/health' || req.path === '/ready') return next();
    const end = process.hrtime.bigint();
    res.on('finish', () => {
      const seconds = Number(process.hrtime.bigint() - end) / 1e9;
      const labels = { method: req.method, route: routeLabel(req, fallbackRoute), status_code: String(res.statusCode) };
      metrics.httpRequestDuration.observe(labels, seconds);
      metrics.httpRequestsTotal.inc(labels);
      if (res.statusCode >= 500) metrics.httpErrorsTotal.inc(labels);
    });
    next();
  };
}

export { client as promClient };
