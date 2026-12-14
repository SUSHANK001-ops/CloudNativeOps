import { createServiceMetrics, promClient, type ServiceMetrics } from '@taskflow/shared-utils';
import { SERVICE_NAME } from './config';

export interface TaskMetrics extends ServiceMetrics {
  tasksCreated: promClient.Counter<'type'>;
  taskTransitions: promClient.Counter<'type' | 'to'>;
  outboxPublished: promClient.Counter<'outcome'>;
  outboxLag: promClient.Gauge;
  queueDepth: promClient.Gauge<'queue' | 'state'>;
  reconcilerActions: promClient.Counter<'action'>;
}

export function createTaskMetrics(): TaskMetrics {
  const base = createServiceMetrics(SERVICE_NAME);
  const registers = [base.registry];
  return {
    ...base,
    tasksCreated: new promClient.Counter({ name: 'taskflow_tasks_created_total', help: 'Tasks created', labelNames: ['type'] as const, registers }),
    taskTransitions: new promClient.Counter({
      name: 'taskflow_task_transitions_total',
      help: 'Task state transitions recorded',
      labelNames: ['type', 'to'] as const,
      registers,
    }),
    outboxPublished: new promClient.Counter({
      name: 'taskflow_outbox_publish_total',
      help: 'Outbox publish attempts by outcome',
      labelNames: ['outcome'] as const,
      registers,
    }),
    outboxLag: new promClient.Gauge({ name: 'taskflow_outbox_unpublished', help: 'Outbox events not yet published', registers }),
    queueDepth: new promClient.Gauge({
      name: 'taskflow_queue_jobs',
      help: 'Jobs in BullMQ by queue and state',
      labelNames: ['queue', 'state'] as const,
      registers,
    }),
    reconcilerActions: new promClient.Counter({
      name: 'taskflow_reconciler_actions_total',
      help: 'Corrective actions taken by the reconciler',
      labelNames: ['action'] as const,
      registers,
    }),
  };
}
