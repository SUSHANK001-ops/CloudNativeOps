import { useState } from 'react';
import { Link } from 'react-router';
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Line, LineChart, Tooltip, XAxis, YAxis } from 'recharts';
import { ArrowRight } from 'lucide-react';
import { PageHeader, SectionHeading } from '@/components/PageHeader';
import { MetricDisplay, MetricStrip } from '@/components/MetricDisplay';
import { ChartContainer, chartTheme, timeTick, tooltipTime } from '@/components/ChartContainer';
import { ActivityTimeline } from '@/components/ActivityTimeline';
import { QueueSummary, WorkerStatus } from '@/components/WorkerStatus';
import { EmptyState, ErrorState, LoadingSkeleton } from '@/components/States';
import { TaskStatusIndicator } from '@/components/StatusIndicator';
import { Select } from '@/components/ui/select';
import { useAuth } from '@/lib/auth';
import { useQueueDepth, useQueues, useRecentEvents, useStats, useTasks, useThroughput, useWorkers, useScope } from '@/lib/queries';
import { formatDuration, formatNumber, formatPercent, formatRelative, shortId, typeLabel } from '@/lib/format';
import type { Range } from '@/lib/api';

const RANGE_OPTIONS: Array<{ value: Range; label: string }> = [
  { value: '15m', label: 'Last 15 min' },
  { value: '1h', label: 'Last hour' },
  { value: '6h', label: 'Last 6 hours' },
  { value: '24h', label: 'Last 24 hours' },
];

export function RangeSelect({ value, onChange }: { value: Range; onChange: (r: Range) => void }) {
  return <Select value={value} onChange={onChange} options={RANGE_OPTIONS} ariaLabel="Time range" className="w-36" />;
}

export function OverviewPage() {
  const { user } = useAuth();
  const scope = useScope();
  const [range, setRange] = useState<Range>('1h');
  const stats = useStats();
  const queues = useQueues();
  const workers = useWorkers();
  const throughput = useThroughput(range);
  const depth = useQueueDepth(range);
  const events = useRecentEvents(10);
  const recent = useTasks({ page: 1, pageSize: 8, sortBy: 'createdAt', sortOrder: 'desc', scope });

  const s = stats.data;
  const queueDepth = queues.data?.data.reduce((acc, q) => acc + q.waiting + q.delayed, 0);
  const onlineWorkers = workers.data?.data.filter((w) => w.status === 'idle' || w.status === 'busy').length;
  const staleWorkers = workers.data?.data.filter((w) => w.status === 'unresponsive').length ?? 0;
  const points = throughput.data?.points ?? [];
  const hasThroughput = points.some((p) => Number(p.succeeded) + Number(p.failed) > 0);
  const depthPoints = depth.data?.points ?? [];

  return (
    <>
      <PageHeader
        title="Overview"
        description={scope === 'all' ? 'Platform-wide activity across all users.' : `Activity for tasks submitted by ${user?.displayName ?? 'you'}.`}
        actions={<RangeSelect value={range} onChange={setRange} />}
      />

      {stats.error ? (
        <ErrorState error={stats.error} onRetry={() => void stats.refetch()} />
      ) : (
        <MetricStrip>
          <MetricDisplay label="Total tasks" value={formatNumber(s?.total)} detail={`${formatNumber(s?.byStatus.PENDING)} pending`} loading={!s} />
          <MetricDisplay label="Active" value={formatNumber(s?.byStatus.PROCESSING)} detail="processing now" loading={!s} />
          <MetricDisplay label="Completed" value={formatNumber(s?.byStatus.COMPLETED)} detail={`${formatNumber(s?.window.completed24h)} in 24 h`} loading={!s} />
          <MetricDisplay
            label="Failed"
            value={formatNumber(s?.byStatus.FAILED)}
            tone={s && s.byStatus.FAILED > 0 ? 'error' : undefined}
            detail={`${formatNumber(s?.window.failed24h)} in 24 h`}
            loading={!s}
          />
          <MetricDisplay label="Success rate" value={formatPercent(s?.successRate)} detail={`avg ${formatDuration(s?.averageDurationMs)} · p95 ${formatDuration(s?.p95DurationMs)}`} loading={!s} />
          <MetricDisplay
            label="Queue depth"
            value={formatNumber(queueDepth)}
            tone={staleWorkers > 0 ? 'warning' : undefined}
            detail={onlineWorkers === undefined ? '—' : `${onlineWorkers} worker${onlineWorkers === 1 ? '' : 's'} online${staleWorkers ? `, ${staleWorkers} stale` : ''}`}
            loading={queueDepth === undefined}
          />
        </MetricStrip>
      )}

      <div className="mt-8 grid gap-x-10 gap-y-8 lg:grid-cols-2">
        <ChartContainer
          title="Job throughput"
          unit={`attempts per ${throughput.data ? throughput.data.bucketSeconds / 60 : 1} min`}
          legend={[
            { label: 'Succeeded', color: chartTheme.colors.success },
            { label: 'Failed', color: chartTheme.colors.error },
          ]}
          loading={throughput.isPending}
          error={throughput.error}
          empty={!hasThroughput}
          onRetry={() => void throughput.refetch()}
        >
          <BarChart data={points} barCategoryGap={2}>
            <CartesianGrid {...chartTheme.grid} />
            <XAxis dataKey="t" tickFormatter={timeTick} minTickGap={40} {...chartTheme.axis} />
            <YAxis allowDecimals={false} width={32} {...chartTheme.axis} />
            <Tooltip {...chartTheme.tooltip} cursor={{ fill: 'var(--elevated)' }} labelFormatter={tooltipTime} />
            <Bar dataKey="succeeded" name="Succeeded" stackId="a" fill={chartTheme.colors.success} isAnimationActive={false} />
            <Bar dataKey="failed" name="Failed" stackId="a" fill={chartTheme.colors.error} radius={[2, 2, 0, 0]} isAnimationActive={false} />
          </BarChart>
        </ChartContainer>

        <ChartContainer
          title="Success rate"
          unit="% of settled tasks per bucket"
          legend={[{ label: 'Success rate', color: chartTheme.colors.accent }]}
          loading={throughput.isPending}
          error={throughput.error}
          empty={!points.some((p) => p.successRate !== null)}
        >
          <LineChart data={points}>
            <CartesianGrid {...chartTheme.grid} />
            <XAxis dataKey="t" tickFormatter={timeTick} minTickGap={40} {...chartTheme.axis} />
            <YAxis domain={[0, 100]} width={32} unit="%" {...chartTheme.axis} />
            <Tooltip {...chartTheme.tooltip} labelFormatter={tooltipTime} formatter={(v) => [`${v}%`, 'Success rate']} />
            <Line type="monotone" dataKey="successRate" stroke={chartTheme.colors.accent} strokeWidth={1.5} dot={false} connectNulls isAnimationActive={false} />
          </LineChart>
        </ChartContainer>

        <ChartContainer
          title="Queue activity"
          unit="jobs waiting (max per bucket, all queues)"
          legend={[
            { label: 'standard', color: chartTheme.colors.accent },
            { label: 'compute', color: chartTheme.colors.warning },
          ]}
          loading={depth.isPending}
          error={depth.error}
          empty={!depthPoints.some((p) => p.standardWaiting !== null || p.computeWaiting !== null)}
        >
          <AreaChart data={depthPoints}>
            <CartesianGrid {...chartTheme.grid} />
            <XAxis dataKey="t" tickFormatter={timeTick} minTickGap={40} {...chartTheme.axis} />
            <YAxis allowDecimals={false} width={32} {...chartTheme.axis} />
            <Tooltip {...chartTheme.tooltip} labelFormatter={tooltipTime} />
            <Area type="monotone" dataKey="standardWaiting" name="standard" stroke={chartTheme.colors.accent} fill={chartTheme.colors.accent} fillOpacity={0.12} strokeWidth={1.5} connectNulls isAnimationActive={false} />
            <Area type="monotone" dataKey="computeWaiting" name="compute" stroke={chartTheme.colors.warning} fill={chartTheme.colors.warning} fillOpacity={0.1} strokeWidth={1.5} connectNulls isAnimationActive={false} />
          </AreaChart>
        </ChartContainer>

        <section>
          <SectionHeading
            title="Queues and workers"
            actions={
              <Link to="/workers" className="inline-flex items-center gap-1 text-xs text-fg-2 hover:text-accent">
                Workers <ArrowRight className="size-3" />
              </Link>
            }
          />
          {queues.data ? <QueueSummary queues={queues.data.data} /> : <LoadingSkeleton rows={2} />}
          <div className="mt-4">
            {workers.data ? (
              workers.data.data.length ? (
                <WorkerStatus workers={workers.data.data.slice(0, 5)} />
              ) : (
                <EmptyState title="No workers reporting" description="Start worker-service to process jobs." className="py-6" />
              )
            ) : (
              <LoadingSkeleton rows={3} />
            )}
          </div>
        </section>
      </div>

      <div className="mt-10 grid gap-x-10 gap-y-8 lg:grid-cols-[minmax(0,1fr)_320px]">
        <section>
          <SectionHeading
            title="Recent tasks"
            actions={
              <Link to="/tasks" className="inline-flex items-center gap-1 text-xs text-fg-2 hover:text-accent">
                All tasks <ArrowRight className="size-3" />
              </Link>
            }
          />
          {recent.error ? (
            <ErrorState error={recent.error} onRetry={() => void recent.refetch()} />
          ) : !recent.data ? (
            <LoadingSkeleton rows={6} />
          ) : recent.data.data.length === 0 ? (
            <EmptyState title="No tasks yet" description="Use New task in the top bar to submit your first job." />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border text-left text-xs text-fg-2">
                    <th className="h-8 pr-3 font-medium">Task</th>
                    <th className="h-8 px-3 font-medium">Type</th>
                    <th className="h-8 px-3 font-medium">Status</th>
                    <th className="h-8 px-3 text-right font-medium">Duration</th>
                    <th className="h-8 pl-3 text-right font-medium">Created</th>
                  </tr>
                </thead>
                <tbody>
                  {recent.data.data.map((t) => (
                    <tr key={t.id} className="h-10 border-b border-border/70">
                      <td className="max-w-[220px] truncate pr-3">
                        <Link to={`/tasks/${t.id}`} className="hover:text-accent">
                          <span className="font-mono text-xs text-fg-2">{shortId(t.id)}</span>
                          {t.name ? <span className="ml-2 text-fg">{t.name}</span> : null}
                        </Link>
                      </td>
                      <td className="whitespace-nowrap px-3 text-fg-2">{typeLabel(t.type)}</td>
                      <td className="px-3">
                        <TaskStatusIndicator status={t.status} />
                      </td>
                      <td className="tnum px-3 text-right text-fg-2">{formatDuration(t.durationMs)}</td>
                      <td className="tnum whitespace-nowrap pl-3 text-right text-fg-3">{formatRelative(t.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
        <section>
          <SectionHeading title="Recent events" />
          {events.error ? (
            <ErrorState error={events.error} />
          ) : !events.data ? (
            <LoadingSkeleton rows={5} />
          ) : events.data.data.length === 0 ? (
            <EmptyState title="No events yet" className="py-6" />
          ) : (
            <ActivityTimeline events={events.data.data} showTask relative />
          )}
        </section>
      </div>
    </>
  );
}
