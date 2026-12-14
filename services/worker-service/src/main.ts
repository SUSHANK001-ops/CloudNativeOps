import express from 'express';
import { Redis } from 'ioredis';
import {
  closeHttpServer,
  createLogger,
  errorHandler,
  notFoundHandler,
  operationalRouter,
  registerGracefulShutdown,
  requestIdMiddleware,
} from '@taskflow/shared-utils';
import { env, SERVICE_NAME, SERVICE_VERSION } from './config';
import { createWorkerMetrics } from './metrics';
import { TaskServiceClient } from './task-client';
import { WorkerRuntime } from './runtime';

async function main(): Promise<void> {
  const logger = createLogger({ service: SERVICE_NAME, level: env.LOG_LEVEL, pretty: env.LOG_PRETTY }).child({ workerId: env.WORKER_ID });
  const metrics = createWorkerMetrics();
  const connections: Redis[] = [];
  const createConnection = () => {
    const conn = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null, enableReadyCheck: true });
    conn.on('error', (err) => logger.warn({ err: err.message }, 'Redis connection error'));
    connections.push(conn);
    return conn;
  };
  const redis = createConnection();

  const runtime = new WorkerRuntime({
    options: {
      workerId: env.WORKER_ID,
      version: SERVICE_VERSION,
      queues: env.WORKER_QUEUES,
      concurrency: env.WORKER_CONCURRENCY,
      lockDurationMs: env.JOB_LOCK_DURATION_MS,
      stalledIntervalMs: env.STALLED_CHECK_INTERVAL_MS,
      maxStalledCount: env.MAX_STALLED_COUNT,
      heartbeatIntervalMs: env.HEARTBEAT_INTERVAL_MS,
    },
    createConnection,
    redis,
    client: new TaskServiceClient(env.TASK_SERVICE_URL, env.INTERNAL_SERVICE_TOKEN),
    logger,
    metrics,
  });

  // The HTTP server only exposes operational endpoints; workers take no traffic.
  const app = express();
  app.disable('x-powered-by');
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
        consumers: async () => {
          if (!runtime.isRunning()) throw new Error('Queue consumers are not running');
        },
      },
    }),
  );
  app.get('/status', (_req, res) => {
    res.json(runtime.snapshot());
  });
  app.use(notFoundHandler());
  app.use(errorHandler(logger));
  const server = app.listen(env.PORT, () => logger.info({ port: env.PORT }, 'worker health server listening'));

  await runtime.start();

  registerGracefulShutdown({
    logger,
    timeoutMs: env.SHUTDOWN_TIMEOUT_MS + 5000,
    steps: [
      {
        name: 'consumers',
        run: async () => {
          const { forced } = await runtime.stop(env.SHUTDOWN_TIMEOUT_MS);
          logger.info({ forced }, 'Consumers stopped');
        },
      },
      { name: 'http', run: () => closeHttpServer(server) },
      { name: 'redis', run: () => Promise.all(connections.map((c) => c.quit().catch(() => c.disconnect()))) },
    ],
  });
}

main().catch((err) => {
  console.error('worker-service failed to start', err);
  process.exit(1);
});
