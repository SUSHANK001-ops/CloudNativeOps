import { createServiceMetrics, promClient, type ServiceMetrics } from '@taskflow/shared-utils';
import { SERVICE_NAME } from './config';

export interface AuthMetrics extends ServiceMetrics {
  authEvents: promClient.Counter<'event' | 'outcome'>;
}

export function createAuthMetrics(): AuthMetrics {
  const base = createServiceMetrics(SERVICE_NAME);
  const authEvents = new promClient.Counter({
    name: 'taskflow_auth_events_total',
    help: 'Authentication events by type and outcome',
    labelNames: ['event', 'outcome'] as const,
    registers: [base.registry],
  });
  return { ...base, authEvents };
}
