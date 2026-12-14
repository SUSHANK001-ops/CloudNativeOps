import { Redis } from 'ioredis';
import { closeHttpServer, createLogger, registerGracefulShutdown } from '@taskflow/shared-utils';
import { env, SERVICE_NAME } from './config';
import { createGateway } from './app';

async function waitForRedis(redis: Redis, logger: ReturnType<typeof createLogger>, timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      await redis.ping();
      return;
    } catch (err) {
      if (Date.now() > deadline) throw err;
      logger.warn({ err: (err as Error).message }, 'Waiting for Redis');
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

async function main(): Promise<void> {
  const logger = createLogger({ service: SERVICE_NAME, level: env.LOG_LEVEL, pretty: env.LOG_PRETTY });
  // Offline queue stays enabled so commands issued during a brief reconnect
  // are queued; maxRetriesPerRequest bounds how long a request can wait.
  const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 1 });
  redis.on('error', (err) => logger.warn({ err: err.message }, 'Redis connection error'));
  process.on('unhandledRejection', (reason) => logger.error({ err: reason }, 'Unhandled promise rejection'));

  // The rate-limit store loads its Lua script at construction time.
  await waitForRedis(redis, logger);

  let shuttingDown = false;
  const app = createGateway({ env, logger, redis, isShuttingDown: () => shuttingDown });
  const server = app.listen(env.PORT, () => logger.info({ port: env.PORT, upstreams: { auth: env.AUTH_SERVICE_URL, task: env.TASK_SERVICE_URL } }, 'api-gateway listening'));
  server.keepAliveTimeout = 65_000;
  server.requestTimeout = env.UPSTREAM_TIMEOUT_MS + 5000;

  registerGracefulShutdown({
    logger,
    onBegin: () => {
      shuttingDown = true;
    },
    steps: [
      { name: 'http', run: () => closeHttpServer(server) },
      { name: 'redis', run: () => redis.quit() },
    ],
  });
}

main().catch((err) => {
  console.error('api-gateway failed to start', err);
  process.exit(1);
});
