import { PageHeader } from '@/components/PageHeader';
import { EmptyState, ErrorState, LoadingSkeleton } from '@/components/States';
import { StatusIndicator, WORKER_TONE } from '@/components/StatusIndicator';
import { MetricDisplay } from '@/components/MetricDisplay';
import { useWorkers } from '@/lib/queries';
import { formatBytes, formatDuration, formatNumber, formatRelative } from '@/lib/format';
import { cn } from '@/lib/utils';

export function WorkersPage() {
  const workers = useWorkers();
  const list = workers.data?.data ?? [];
  const online = list.filter((w) => w.status === 'idle' || w.status === 'busy');
  const capacity = online.reduce((a, w) => a + w.concurrency, 0);
  const active = online.reduce((a, w) => a + w.activeJobs, 0);
  const perMin = online.reduce((a, w) => a + w.jobsLastMinute, 0);

  const headers = ['Worker ID', 'Status', 'Queues', 'Active', 'Completed', 'Failed', 'Rate', 'Avg exec', 'Memory', 'Last heartbeat'];
  return (
    <>
      <PageHeader
        title="Workers"
        description="Each replica publishes a heartbeat to Redis every 5 s. A worker is marked unresponsive after 15 s without one, and hidden 10 min after it stops."
      />
      <div className="mb-8 grid grid-cols-2 border-y border-border sm:grid-cols-4 sm:divide-x sm:divide-border">
        <MetricDisplay label="Online replicas" value={formatNumber(online.length)} detail={`${list.length - online.length} stopped or stale`} loading={!workers.data} />
        <MetricDisplay label="Slot utilisation" value={capacity ? `${Math.round((active / capacity) * 100)}%` : '—'} detail={`${active} of ${capacity} slots busy`} loading={!workers.data} />
        <MetricDisplay label="Jobs / min" value={formatNumber(perMin)} detail="finished in the last 60 s" loading={!workers.data} />
        <MetricDisplay
          label="Unresponsive"
          value={formatNumber(list.filter((w) => w.status === 'unresponsive').length)}
          tone={list.some((w) => w.status === 'unresponsive') ? 'error' : undefined}
          detail="no heartbeat for 15 s"
          loading={!workers.data}
        />
      </div>

      {workers.error ? (
        <ErrorState error={workers.error} onRetry={() => void workers.refetch()} />
      ) : !workers.data ? (
        <LoadingSkeleton rows={4} />
      ) : list.length === 0 ? (
        <EmptyState title="No workers have reported" description="Start replicas with: docker compose up -d --scale worker-service=3" />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border text-xs text-fg-2">
                {headers.map((h, i) => (
                  <th key={h} scope="col" className={cn('h-8 whitespace-nowrap px-3 font-medium first:pl-0', i < 3 ? 'text-left' : 'text-right')}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {list.map((w) => (
                <tr key={w.workerId} className={cn('h-11 border-b border-border/70', w.status === 'stopped' && 'opacity-60')}>
                  <td className="max-w-[260px] pr-3">
                    <div className="truncate font-mono text-xs text-fg" title={w.workerId}>
                      {w.workerId}
                    </div>
                    <div className="text-2xs text-fg-3">
                      v{w.version} · up {formatRelative(w.startedAt).replace(' ago', '')}
                    </div>
                  </td>
                  <td className="px-3">
                    <StatusIndicator tone={WORKER_TONE[w.status]} label={w.status} pulse={w.status === 'busy'} className="capitalize" />
                  </td>
                  <td className="px-3 font-mono text-xs text-fg-2">{w.queues.join(', ')}</td>
                  <td className="tnum px-3 text-right text-fg">
                    {w.activeJobs}
                    <span className="text-fg-3">/{w.concurrency}</span>
                  </td>
                  <td className="tnum px-3 text-right text-fg-2">{formatNumber(w.completedJobs)}</td>
                  <td className={cn('tnum px-3 text-right', w.failedJobs > 0 ? 'text-error' : 'text-fg-2')}>{formatNumber(w.failedJobs)}</td>
                  <td className="tnum whitespace-nowrap px-3 text-right text-fg-2">{w.jobsLastMinute}/min</td>
                  <td className="tnum px-3 text-right text-fg-2">{formatDuration(w.averageExecutionMs)}</td>
                  <td className="tnum px-3 text-right text-fg-2">{formatBytes(w.memoryRssBytes)}</td>
                  <td className={cn('tnum whitespace-nowrap pl-3 text-right', w.status === 'unresponsive' ? 'text-error' : 'text-fg-2')} title={w.lastHeartbeatAt}>
                    {formatRelative(w.lastHeartbeatAt)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-2 text-xs text-fg-3">Counters are per process and reset when a replica restarts. Durable history is in the Metrics page.</p>
        </div>
      )}
    </>
  );
}
