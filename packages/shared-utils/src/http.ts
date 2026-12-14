import { randomUUID } from 'node:crypto';
import express, { type ErrorRequestHandler, type NextFunction, type Request, type Response, type Router } from 'express';
import { pinoHttp } from 'pino-http';
import { ERROR_CODES, type ApiErrorBody } from '@taskflow/shared-types';
import { AppError } from './errors';
import type { Logger } from './logger';
import type { ServiceMetrics } from './metrics';

export const REQUEST_ID_HEADER = 'x-request-id';
const REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;

declare module 'express-serve-static-core' {
  interface Request {
    requestId: string;
  }
}

/** Accepts a well-formed upstream request ID or generates a new one. */
export function requestIdMiddleware() {
  return (req: Request, res: Response, next: NextFunction): void => {
    const incoming = req.header(REQUEST_ID_HEADER);
    req.requestId = incoming && REQUEST_ID_PATTERN.test(incoming) ? incoming : randomUUID();
    res.setHeader(REQUEST_ID_HEADER, req.requestId);
    next();
  };
}

export function requestLogger(logger: Logger) {
  return pinoHttp({
    logger,
    genReqId: (req) => (req as unknown as Request).requestId ?? randomUUID(),
    customProps: (req) => ({ requestId: (req as unknown as Request).requestId }),
    autoLogging: {
      ignore: (req) => ['/health', '/ready', '/metrics'].includes((req.url ?? '').split('?')[0] ?? ''),
    },
    customLogLevel: (_req, res, err) => {
      if (err || res.statusCode >= 500) return 'error';
      if (res.statusCode >= 400) return 'warn';
      return 'info';
    },
    serializers: {
      req: (req) => ({ method: req.method, url: req.url, remoteAddress: req.remoteAddress }),
      res: (res) => ({ statusCode: res.statusCode }),
    },
  });
}

export function notFoundHandler() {
  return (req: Request, _res: Response, next: NextFunction): void => {
    next(AppError.notFound(`Route ${req.method} ${req.path} not found`));
  };
}

/** Converts every error into the standard `{ error: { code, message } }` body. */
export function errorHandler(logger: Logger): ErrorRequestHandler {
  return (err, req, res, _next) => {
    let appError: AppError;
    if (err instanceof AppError) {
      appError = err;
    } else if (err?.type === 'entity.too.large') {
      appError = new AppError(413, ERROR_CODES.PAYLOAD_TOO_LARGE, 'Request body is too large');
    } else if (err?.type === 'entity.parse.failed') {
      appError = new AppError(400, ERROR_CODES.VALIDATION_FAILED, 'Request body is not valid JSON');
    } else {
      appError = new AppError(500, ERROR_CODES.INTERNAL_ERROR, 'An unexpected error occurred');
    }
    if (appError.status >= 500) {
      logger.error({ err, requestId: req.requestId }, 'Unhandled request error');
    }
    const body: ApiErrorBody = {
      error: {
        code: appError.code,
        message: appError.expose ? appError.message : 'An unexpected error occurred',
        requestId: req.requestId,
        ...(appError.details !== undefined && appError.expose ? { details: appError.details } : {}),
      },
    };
    if (res.headersSent) return;
    res.status(appError.status).json(body);
  };
}

export type ReadinessCheck = () => Promise<void>;

/**
 * /health reports liveness only (the process is serving HTTP).
 * /ready runs dependency checks and returns 503 when any fails, so that an
 * orchestrator stops routing traffic without restarting the container.
 */
export function operationalRouter(options: {
  service: string;
  version: string;
  metrics: ServiceMetrics;
  checks: Record<string, ReadinessCheck>;
  isShuttingDown?: () => boolean;
}): Router {
  const router = express.Router();
  const startedAt = new Date().toISOString();

  router.get('/health', (_req, res) => {
    res.json({ status: 'ok', service: options.service, version: options.version, startedAt, uptimeSeconds: Math.round(process.uptime()) });
  });

  router.get('/ready', async (_req, res) => {
    if (options.isShuttingDown?.()) {
      res.status(503).json({ status: 'shutting_down', service: options.service, checks: {} });
      return;
    }
    const results: Record<string, { status: 'ok' | 'fail'; latencyMs: number; error?: string }> = {};
    await Promise.all(
      Object.entries(options.checks).map(async ([name, check]) => {
        const start = Date.now();
        try {
          await withTimeout(check(), 2000, `${name} check timed out`);
          results[name] = { status: 'ok', latencyMs: Date.now() - start };
        } catch (err) {
          results[name] = { status: 'fail', latencyMs: Date.now() - start, error: (err as Error).message };
        }
      }),
    );
    const ready = Object.values(results).every((r) => r.status === 'ok');
    res.status(ready ? 200 : 503).json({ status: ready ? 'ready' : 'not_ready', service: options.service, checks: results });
  });

  router.get('/metrics', async (_req, res) => {
    res.setHeader('Content-Type', options.metrics.registry.contentType);
    res.send(await options.metrics.registry.metrics());
  });

  return router;
}

export async function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
