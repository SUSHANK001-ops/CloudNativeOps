import fs from 'node:fs';
import path from 'node:path';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import cors from 'cors';
import { rateLimit } from 'express-rate-limit';
import { RedisStore, type RedisReply } from 'rate-limit-redis';
import swaggerUi from 'swagger-ui-express';
import YAML from 'yaml';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import { ERROR_CODES } from '@taskflow/shared-types';
import {
  AppError,
  createServiceMetrics,
  errorHandler,
  extractBearer,
  httpMetricsMiddleware,
  notFoundHandler,
  operationalRouter,
  promClient,
  requestIdMiddleware,
  requestLogger,
  validationError,
  verifyAccessToken,
  type Logger,
} from '@taskflow/shared-utils';
import { SERVICE_NAME, SERVICE_VERSION, type Env } from './config';
import { CREDENTIAL_PATHS, PUBLIC_PATHS, ROUTES, matchRoute, routeGroup } from './routes-table';
import { createUpstreamProxy } from './proxy';
import { latencyRanges, latencyRecorder, latencySeries } from './latency';

export interface GatewayDeps {
  env: Env;
  logger: Logger;
  redis: Redis;
  isShuttingDown?: () => boolean;
}

async function checkUpstream(url: string): Promise<void> {
  const res = await fetch(`${url}/ready`, { signal: AbortSignal.timeout(1500) });
  if (!res.ok) throw new Error(`upstream not ready (${res.status})`);
}

/** Rejects dot segments, encoded slashes and backslashes before routing. */
const UNSAFE_PATH = /(^|\/)\.{1,2}(\/|$)|%2e|%2f|%5c|\\/i;

export function createGateway(deps: GatewayDeps): Express {
  const { env, logger, redis } = deps;
  const metrics = createServiceMetrics(SERVICE_NAME);
  const upstreamErrors = new promClient.Counter({
    name: 'taskflow_gateway_upstream_errors_total',
    help: 'Proxied requests that failed because an upstream was unavailable or timed out',
    labelNames: ['upstream', 'reason'] as const,
    registers: [metrics.registry],
  });
  const rateLimited = new promClient.Counter({
    name: 'taskflow_gateway_rate_limited_total',
    help: 'Requests rejected by the rate limiter',
    labelNames: ['limiter'] as const,
    registers: [metrics.registry],
  });

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', env.TRUST_PROXY_HOPS);

  app.use(requestIdMiddleware());
  app.use(
    operationalRouter({
      service: SERVICE_NAME,
      version: SERVICE_VERSION,
      metrics,
      checks: {
        redis: async () => {
          await redis.ping();
        },
        authService: () => checkUpstream(env.AUTH_SERVICE_URL),
        taskService: () => checkUpstream(env.TASK_SERVICE_URL),
      },
      isShuttingDown: deps.isShuttingDown,
    }),
  );
  app.use(requestLogger(logger));
  app.use(httpMetricsMiddleware(metrics, (req) => routeGroup(req.path)));
  app.use(latencyRecorder(redis, logger));
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          // Swagger UI needs inline styles; scripts stay same-origin only.
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:'],
          frameAncestors: ["'none'"],
        },
      },
      crossOriginResourcePolicy: { policy: 'same-origin' },
    }),
  );
  app.use(
    cors({
      origin: (origin, cb) => cb(null, !origin || env.CORS_ORIGINS.includes(origin)),
      credentials: true,
      methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Authorization', 'Content-Type', 'Idempotency-Key', 'X-Request-Id'],
      exposedHeaders: ['X-Request-Id', 'Idempotent-Replayed', 'Location', 'Content-Disposition', 'RateLimit-Remaining'],
      maxAge: 600,
    }),
  );

  app.use((req, _res, next) => {
    if (UNSAFE_PATH.test(req.path) || UNSAFE_PATH.test(req.originalUrl.split('?')[0] ?? '')) {
      return next(AppError.badRequest('Request path is not allowed'));
    }
    const length = Number(req.header('content-length') ?? 0);
    if (length > env.MAX_BODY_BYTES) return next(new AppError(413, ERROR_CODES.PAYLOAD_TOO_LARGE, 'Request body is too large'));
    next();
  });

  // Rate limits are shared across gateway replicas through Redis. If Redis is
  // unavailable the limiter fails open rather than taking the API down.
  const store = (prefix: string) =>
    new RedisStore({ prefix, sendCommand: (command: string, ...args: string[]) => redis.call(command, ...args) as Promise<RedisReply> });
  const onLimit = (name: string) => (req: Request, res: Response) => {
    rateLimited.inc({ limiter: name });
    res.status(429).json({ error: { code: ERROR_CODES.RATE_LIMITED, message: 'Too many requests; slow down and retry later', requestId: req.requestId } });
  };
  app.use(
    '/api/',
    rateLimit({
      windowMs: env.RATE_LIMIT_WINDOW_MS,
      limit: env.RATE_LIMIT_MAX,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      passOnStoreError: true,
      store: store('taskflow:rl:global:'),
      handler: onLimit('global'),
    }),
  );
  app.use(
    rateLimit({
      windowMs: env.AUTH_RATE_LIMIT_WINDOW_MS,
      limit: env.AUTH_RATE_LIMIT_MAX,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      passOnStoreError: true,
      // Count only failed credential attempts, which is what brute force produces.
      skipSuccessfulRequests: true,
      skip: (req) => !CREDENTIAL_PATHS.has(req.path),
      store: store('taskflow:rl:auth:'),
      handler: onLimit('credentials'),
    }),
  );

  // API documentation
  if (env.SWAGGER_ENABLED) {
    const specPath = [path.resolve(__dirname, '../openapi/openapi.yaml'), path.resolve(process.cwd(), 'openapi/openapi.yaml')].find((p) => fs.existsSync(p));
    if (specPath) {
      const spec = YAML.parse(fs.readFileSync(specPath, 'utf8'));
      app.get('/api/openapi.json', (_req, res) => {
        res.json(spec);
      });
      app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(spec, { customSiteTitle: 'TaskFlow API' }));
    } else {
      logger.warn('OpenAPI spec not found; /api/docs disabled');
    }
  }

  // Authentication at the edge. Upstreams verify the token again.
  app.use('/api/', (req: Request, _res: Response, next: NextFunction) => {
    const full = `/api${req.path}`;
    if (!matchRoute(full) || PUBLIC_PATHS.has(full) || req.method === 'OPTIONS') return next();
    const token = extractBearer(req.header('authorization'));
    if (!token) return next(AppError.unauthenticated());
    verifyAccessToken(token, env.JWT_ACCESS_SECRET);
    next();
  });

  // Served by the gateway itself: latency it measured for every API request.
  app.get('/api/v1/metrics/api-latency', async (req, res) => {
    const parsed = z.object({ range: z.enum(latencyRanges as [string, ...string[]]).default('1h') }).safeParse(req.query);
    if (!parsed.success) throw validationError(parsed.error);
    res.json(await latencySeries(redis, parsed.data.range as never));
  });

  app.use(
    createUpstreamProxy({
      target: env.AUTH_SERVICE_URL,
      routes: ROUTES.filter((r) => r.upstream === 'auth'),
      timeoutMs: env.UPSTREAM_TIMEOUT_MS,
      logger,
      upstreamErrors,
      upstreamName: 'auth-service',
    }),
  );
  app.use(
    createUpstreamProxy({
      target: env.TASK_SERVICE_URL,
      routes: ROUTES.filter((r) => r.upstream === 'task'),
      timeoutMs: env.UPSTREAM_TIMEOUT_MS,
      logger,
      upstreamErrors,
      upstreamName: 'task-service',
    }),
  );

  app.use(notFoundHandler());
  app.use(errorHandler(logger));
  return app;
}
