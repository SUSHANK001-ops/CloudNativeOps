import type { QueueStatsDto, WorkerDto } from '@taskflow/shared-types';
import { Link } from 'react-router';
import { formatDuration, formatNumber, formatRelative } from '@/lib/format';
import { StatusIndicator, WORKER_TONE } from './StatusIndicator';

/** Compact worker list for the overview page. */
export function WorkerStatus({ workers }: { workers: WorkerDto[] }) {
  return (
    <ul className="flex flex-col divide-y divide-border/70">
      {workers.map((w) => (
        <li key={w.workerId} className="flex items-center gap-3 py-2">
          <StatusIndicator tone={WORKER_TONE[w.status]} label={w.status} className="w-24 capitalize" />
          <span className="min-w-0 flex-1 truncate font-mono text-xs text-fg" title={w.workerId}>
            {w.workerId}
          </span>
          <span className="tnum text-xs text-fg-2">
            {w.activeJobs}/{w.concurrency} active
          </span>
          <span className="tnum hidden w-16 text-right text-xs text-fg-3 sm:inline">{formatRelative(w.lastHeartbeatAt)}</span>
        </li>
      ))}
    </ul>
  );
}

/** One line per queue with depth and throughput. */
export function QueueSummary({ queues }: { queues: QueueStatsDto[] }) {
  return (
    <ul className="flex flex-col divide-y divide-border/70">
      {queues.map((q) => {
        const depth = q.waiting + q.delayed;
        return (
          <li key={q.name} className="flex items-center gap-3 py-2">
            <Link to="/queues" className="w-20 font-mono text-xs text-fg hover:text-accent">
              {q.name}
            </Link>
            <div className="h-1 flex-1 overflow-hidden rounded-full bg-elevated" aria-hidden>
              <div className="h-full rounded-full bg-accent" style={{ width: `${Math.min(100, depth === 0 ? 0 : 8 + Math.log10(depth + 1) * 30)}%` }} />
            </div>
            <span className="tnum w-20 text-right text-xs text-fg-2">{formatNumber(depth)} queued</span>
            <span className="tnum w-16 text-right text-xs text-fg-2">{formatNumber(q.active)} active</span>
            <span className="tnum hidden w-20 text-right text-xs text-fg-3 sm:inline" title="Average wait over the last hour">
              {formatDuration(q.averageWaitMs)}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
