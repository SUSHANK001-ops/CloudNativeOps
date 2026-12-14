import { useState } from 'react';
import { Area, AreaChart, CartesianGrid, Tooltip, XAxis, YAxis } from 'recharts';
import { PageHeader, SectionHeading } from '@/components/PageHeader';
import { ChartContainer, chartTheme, timeTick, tooltipTime } from '@/components/ChartContainer';
import { ErrorState, LoadingSkeleton } from '@/components/States';
import { StatusIndicator } from '@/components/StatusIndicator';
import { useQueueDepth, useQueues } from '@/lib/queries';
import { formatDuration, formatNumber } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { Range } from '@/lib/api';
import { RangeSelect } from './OverviewPage';

const QUEUE_PURPOSE: Record<string, string> = {
  standard: 'CSV processing, data compression',
  compute: 'PDF reports, CPU benchmarks',
};

export function QueuesPage() {
  const queues = useQueues();
  const [range, setRange] = useState<Range>('1h');
  const depth = useQueueDepth(range);

  const headers = ['Queue', 'Status', 'Waiting', 'Active', 'Delayed', 'Completed 24h', 'Failed 24h', 'Rate', 'Avg wait', 'Workers'];
  return (
    <>
      <PageHeader title="Queues" description="Live depth from BullMQ. Completed and failed counts, processing rate and wait time come from PostgreSQL task records." />
      {queues.error ? (
        <ErrorState error={queues.error} onRetry={() => void queues.refetch()} />
      ) : !queues.data ? (
        <LoadingSkeleton rows={3} />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border text-xs text-fg-2">
                {headers.map((h, i) => (
                  <th key={h} scope="col" className={cn('h-8 whitespace-nowrap px-3 font-medium first:pl-0', i < 2 ? 'text-left' : 'text-right')}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {queues.data.data.map((q) => (
                <tr key={q.name} className="h-12 border-b border-border/70">
                  <td className="pr-3">
                    <div className="font-mono text-sm text-fg">{q.name}</div>
                    <div className="text-xs text-fg-3">{QUEUE_PURPOSE[q.name]}</div>
                  </td>
                  <td className="px-3">
                    {q.paused ? (
                      <StatusIndicator tone="warning" label="Paused" />
                    ) : q.workerCount === 0 ? (
                      <StatusIndicator tone="error" label="No consumers" />
                    ) : (
                      <StatusIndicator tone="success" label="Consuming" />
                    )}
                  </td>
                  <td className="tnum px-3 text-right text-fg">{formatNumber(q.waiting)}</td>
                  <td className="tnum px-3 text-right text-fg">{formatNumber(q.active)}</td>
                  <td className="tnum px-3 text-right text-fg-2">{formatNumber(q.delayed)}</td>
                  <td className="tnum px-3 text-right text-fg-2">{formatNumber(q.completed24h)}</td>
                  <td className={cn('tnum px-3 text-right', q.failed24h > 0 ? 'text-error' : 'text-fg-2')}>{formatNumber(q.failed24h)}</td>
                  <td className="tnum whitespace-nowrap px-3 text-right text-fg-2">{q.processingRatePerMin}/min</td>
                  <td className="tnum px-3 text-right text-fg-2">{formatDuration(q.averageWaitMs)}</td>
                  <td className="tnum pl-3 text-right text-fg">{q.workerCount}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-2 text-xs text-fg-3">Rate: attempts finished per minute over the last 5 minutes. Avg wait: time from enqueue to attempt start over the last hour. Delayed jobs are waiting for a retry backoff.</p>
        </div>
      )}

      <div className="mt-10">
        <SectionHeading title="Depth over time" description="Sampled every 15 s by task-service; each point shows the maximum in its bucket." actions={<RangeSelect value={range} onChange={setRange} />} />
        <div className="grid gap-x-10 gap-y-8 lg:grid-cols-2">
          {(['standard', 'compute'] as const).map((name) => (
            <ChartContainer
              key={name}
              title={name}
              unit="jobs"
              legend={[
                { label: 'Waiting', color: chartTheme.colors.accent },
                { label: 'Active', color: chartTheme.colors.success },
                { label: 'Delayed', color: chartTheme.colors.warning },
              ]}
              loading={depth.isPending}
              error={depth.error}
              empty={!depth.data?.points.some((p) => p[`${name}Waiting`] !== null)}
            >
              <AreaChart data={depth.data?.points ?? []}>
                <CartesianGrid {...chartTheme.grid} />
                <XAxis dataKey="t" tickFormatter={timeTick} minTickGap={40} {...chartTheme.axis} />
                <YAxis allowDecimals={false} width={32} {...chartTheme.axis} />
                <Tooltip {...chartTheme.tooltip} labelFormatter={tooltipTime} />
                <Area type="monotone" dataKey={`${name}Waiting`} name="Waiting" stroke={chartTheme.colors.accent} fill={chartTheme.colors.accent} fillOpacity={0.12} strokeWidth={1.5} connectNulls isAnimationActive={false} />
                <Area type="monotone" dataKey={`${name}Active`} name="Active" stroke={chartTheme.colors.success} fill="transparent" strokeWidth={1.5} connectNulls isAnimationActive={false} />
                <Area type="monotone" dataKey={`${name}Delayed`} name="Delayed" stroke={chartTheme.colors.warning} fill="transparent" strokeWidth={1.25} strokeDasharray="3 3" connectNulls isAnimationActive={false} />
              </AreaChart>
            </ChartContainer>
          ))}
        </div>
      </div>
    </>
  );
}
