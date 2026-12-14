import { Redis } from 'ioredis';
import { closeHttpServer, createLogger, registerGracefulShutdown } from '@taskflow/shared-utils';
import { env, SERVICE_NAME } from './config';
import { createGateway } from './app';

function main(): void {
  const logger = createLogger({ service: SERVICE_NAME, level: env.LOG_LEVEL, pretty: env.LOG_PRETTY });
  const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 1, enableOfflineQueue: false });
  redis.on('error', (err) => logger.warn({ err: err.message }, 'Redis connection error'));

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

main();
