import express, { type Express } from 'express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import {
  errorHandler,
  httpMetricsMiddleware,
  notFoundHandler,
  operationalRouter,
  requestIdMiddleware,
  requestLogger,
  type Logger,
} from '@taskflow/shared-utils';
import { SERVICE_NAME, SERVICE_VERSION, type Env } from './config';
import { checkDatabase } from './db';
import { createRoutes } from './routes';
import type { AuthMetrics } from './metrics';

export function createApp(deps: { env: Env; logger: Logger; metrics: AuthMetrics; isShuttingDown?: () => boolean }): Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use(requestIdMiddleware());
  app.use(
    operationalRouter({
      service: SERVICE_NAME,
      version: SERVICE_VERSION,
      metrics: deps.metrics,
      checks: { database: checkDatabase },
      isShuttingDown: deps.isShuttingDown,
    }),
  );
  app.use(requestLogger(deps.logger));
  app.use(httpMetricsMiddleware(deps.metrics));
  app.use(helmet());
  app.use(express.json({ limit: deps.env.JSON_BODY_LIMIT }));
  app.use(cookieParser());

  app.use(createRoutes(deps));
  app.use(notFoundHandler());
  app.use(errorHandler(deps.logger));
  return app;
}
