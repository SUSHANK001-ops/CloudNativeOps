import express, { type Express } from 'express';
import helmet from 'helmet';
import type { Redis } from 'ioredis';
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
import { createInternalRoutes, createPublicRoutes } from './routes';
import { TasksService } from './tasks.service';
import { LifecycleService } from './lifecycle.service';
import { OperationsService } from './operations';
import type { TaskQueues } from './queue';
import type { TaskMetrics } from './metrics';

export interface AppDeps {
  env: Env;
  logger: Logger;
  metrics: TaskMetrics;
  redis: Redis;
  queues: TaskQueues;
  onOutboxWrite?: () => void;
  isShuttingDown?: () => boolean;
}

export function createApp(deps: AppDeps): { app: Express; ops: OperationsService } {
  const tasks = new TasksService({ env: deps.env, logger: deps.logger, queues: deps.queues, metrics: deps.metrics, onOutboxWrite: deps.onOutboxWrite });
  const lifecycle = new LifecycleService({ logger: deps.logger, metrics: deps.metrics });
  const ops = new OperationsService({
    queues: deps.queues,
    redis: deps.redis,
    logger: deps.logger,
    metrics: deps.metrics,
    sampleIntervalMs: deps.env.QUEUE_SAMPLE_INTERVAL_MS,
  });

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(requestIdMiddleware());
  app.use(
    operationalRouter({
      service: SERVICE_NAME,
      version: SERVICE_VERSION,
      metrics: deps.metrics,
      checks: {
        database: checkDatabase,
        redis: async () => {
          await deps.redis.ping();
        },
      },
      isShuttingDown: deps.isShuttingDown,
    }),
  );
  app.use(requestLogger(deps.logger));
  app.use(httpMetricsMiddleware(deps.metrics));
  app.use(helmet());

  // The internal router has its own larger body limit for result artifacts.
  app.use('/internal', createInternalRoutes({ env: deps.env, lifecycle }));
  app.use(express.json({ limit: deps.env.JSON_BODY_LIMIT }));
  app.use(createPublicRoutes({ env: deps.env, tasks, ops }));

  app.use(notFoundHandler());
  app.use(errorHandler(deps.logger));
  return { app, ops };
}
