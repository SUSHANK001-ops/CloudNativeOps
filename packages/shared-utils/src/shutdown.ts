import type { Server } from 'node:http';
import type { Logger } from './logger';

export interface ShutdownStep {
  name: string;
  run: () => Promise<unknown>;
}

/**
 * Registers SIGTERM/SIGINT handlers that run cleanup steps in order with an
 * overall deadline. Kubernetes and Docker send SIGTERM, then SIGKILL after the
 * grace period, so the deadline must stay below that period.
 */
export function registerGracefulShutdown(options: {
  logger: Logger;
  steps: ShutdownStep[];
  timeoutMs?: number;
  onBegin?: () => void;
}): { isShuttingDown: () => boolean } {
  let shuttingDown = false;
  const timeoutMs = options.timeoutMs ?? 20_000;

  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    options.onBegin?.();
    options.logger.info({ signal }, 'Shutdown started');
    const deadline = setTimeout(() => {
      options.logger.error({ timeoutMs }, 'Shutdown deadline exceeded, forcing exit');
      process.exit(1);
    }, timeoutMs);
    deadline.unref();

    let exitCode = 0;
    for (const step of options.steps) {
      try {
        await step.run();
        options.logger.info({ step: step.name }, 'Shutdown step completed');
      } catch (err) {
        exitCode = 1;
        options.logger.error({ err, step: step.name }, 'Shutdown step failed');
      }
    }
    options.logger.info('Shutdown complete');
    options.logger.flush?.();
    process.exit(exitCode);
  };

  process.once('SIGTERM', () => void shutdown('SIGTERM'));
  process.once('SIGINT', () => void shutdown('SIGINT'));
  return { isShuttingDown: () => shuttingDown };
}

/** Stops accepting connections and resolves once in-flight requests finish. */
export function closeHttpServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
    server.closeIdleConnections?.();
  });
}
