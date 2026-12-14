import { closeHttpServer, createLogger, registerGracefulShutdown } from '@taskflow/shared-utils';
import { env, SERVICE_NAME } from './config';
import { prisma } from './db';
import { createApp } from './app';
import { createTaskMetrics } from './metrics';
import { closeQueues, createQueues, createRedis } from './queue';
import { OutboxRelay } from './outbox';
import { Reconciler } from './reconciler';

async function main(): Promise<void> {
  const logger = createLogger({ service: SERVICE_NAME, level: env.LOG_LEVEL, pretty: env.LOG_PRETTY });
  const metrics = createTaskMetrics();

  // Producer connection fails fast while Redis is down so that the outbox
  // records the failure and retries instead of blocking a transaction.
  const queueRedis = createRedis(env.REDIS_URL, { enableOfflineQueue: false, maxRetriesPerRequest: 1 });
  const redis = createRedis(env.REDIS_URL, { maxRetriesPerRequest: 2 });
  for (const conn of [queueRedis, redis]) conn.on('error', (err) => logger.warn({ err: err.message }, 'Redis connection error'));

  await prisma.$connect();
  const queues = createQueues(queueRedis);

  const relay = new OutboxRelay({ queues, logger, metrics, pollIntervalMs: env.OUTBOX_POLL_INTERVAL_MS, backoffBaseMs: env.RETRY_BACKOFF_BASE_MS });
  const reconciler = new Reconciler({
    queues,
    logger,
    metrics,
    intervalMs: env.RECONCILE_INTERVAL_MS,
    pendingAfterMs: env.PENDING_RECONCILE_AFTER_MS,
    heartbeatStaleMs: env.HEARTBEAT_STALE_MS,
    onOutboxWrite: () => relay.trigger(),
  });

  let shuttingDown = false;
  const { app, ops } = createApp({ env, logger, metrics, redis, queues, onOutboxWrite: () => relay.trigger(), isShuttingDown: () => shuttingDown });

  if (env.BACKGROUND_JOBS_ENABLED) {
    relay.start();
    reconciler.start();
    ops.startSampler();
  }

  const server = app.listen(env.PORT, () => logger.info({ port: env.PORT, backgroundJobs: env.BACKGROUND_JOBS_ENABLED }, 'task-service listening'));
  server.keepAliveTimeout = 65_000;

  registerGracefulShutdown({
    logger,
    onBegin: () => {
      shuttingDown = true;
      reconciler.stop();
      ops.stopSampler();
    },
    steps: [
      { name: 'http', run: () => closeHttpServer(server) },
      { name: 'outbox-relay', run: () => relay.stop() },
      { name: 'queues', run: () => closeQueues(queues) },
      { name: 'redis', run: () => Promise.all([redis.quit(), queueRedis.quit()]) },
      { name: 'database', run: () => prisma.$disconnect() },
    ],
  });
}

main().catch((err) => {
  console.error('task-service failed to start', err);
  process.exit(1);
});
