import { closeHttpServer, createLogger, registerGracefulShutdown } from '@taskflow/shared-utils';
import { env, SERVICE_NAME } from './config';
import { prisma } from './db';
import { createApp } from './app';
import { createAuthMetrics } from './metrics';
import { bootstrapAdmin } from './bootstrap';
import { TokenService } from './tokens';

async function main(): Promise<void> {
  const logger = createLogger({ service: SERVICE_NAME, level: env.LOG_LEVEL, pretty: env.LOG_PRETTY });
  const metrics = createAuthMetrics();

  await prisma.$connect();
  await bootstrapAdmin(env, logger);

  const tokens = new TokenService(env, logger);
  const purge = setInterval(() => {
    tokens
      .purgeExpired()
      .then((count) => count > 0 && logger.info({ count }, 'Purged expired refresh tokens'))
      .catch((err) => logger.error({ err }, 'Refresh token purge failed'));
  }, 3_600_000);
  purge.unref();

  let shuttingDown = false;
  const app = createApp({ env, logger, metrics, isShuttingDown: () => shuttingDown });
  const server = app.listen(env.PORT, () => logger.info({ port: env.PORT }, 'auth-service listening'));
  server.keepAliveTimeout = 65_000;

  registerGracefulShutdown({
    logger,
    onBegin: () => {
      shuttingDown = true;
      clearInterval(purge);
    },
    steps: [
      { name: 'http', run: () => closeHttpServer(server) },
      { name: 'database', run: () => prisma.$disconnect() },
    ],
  });
}

main().catch((err) => {
  console.error('auth-service failed to start', err);
  process.exit(1);
});
