import { createServiceMetrics, promClient, type ServiceMetrics } from '@taskflow/shared-utils';
import { SERVICE_NAME } from './constants';

export interface WorkerMetrics extends ServiceMetrics {
  jobsProcessed: promClient.Counter<'queue' | 'type' | 'outcome'>;
  jobDuration: promClient.Histogram<'queue' | 'type' | 'outcome'>;
  activeJobs: promClient.Gauge<'queue'>;
  workerUp: promClient.Gauge;
}

export function createWorkerMetrics(): WorkerMetrics {
  const base = createServiceMetrics(SERVICE_NAME);
  const registers = [base.registry];
  return {
    ...base,
    jobsProcessed: new promClient.Counter({
      name: 'taskflow_jobs_processed_total',
      help: 'Jobs processed by outcome (succeeded, failed, retried, skipped)',
      labelNames: ['queue', 'type', 'outcome'] as const,
      registers,
    }),
    jobDuration: new promClient.Histogram({
      name: 'taskflow_job_duration_seconds',
      help: 'Job processing duration in seconds',
      labelNames: ['queue', 'type', 'outcome'] as const,
      buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60],
      registers,
    }),
    activeJobs: new promClient.Gauge({ name: 'taskflow_worker_active_jobs', help: 'Jobs currently executing', labelNames: ['queue'] as const, registers }),
    workerUp: new promClient.Gauge({ name: 'taskflow_worker_up', help: '1 while the worker is consuming jobs', registers }),
  };
}
