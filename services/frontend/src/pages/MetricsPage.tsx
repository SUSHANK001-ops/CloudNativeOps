import { useState } from 'react';
import { Bar, BarChart, CartesianGrid, Line, LineChart, Tooltip, XAxis, YAxis } from 'recharts';
import { TASK_TYPE_LABELS } from '@taskflow/shared-types';
import { PageHeader } from '@/components/PageHeader';
import { ChartContainer, chartTheme, timeTick, tooltipTime } from '@/components/ChartContainer';
import { useApiLatency, useDurations, useDurationsByType, useQueueDepth, useThroughput, useWorkerActivity } from '@/lib/queries';
import type { Range } from '@/lib/api';
import { RangeSelect } from './OverviewPage';

const msTick = (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(v >= 10_000 ? 0 : 1)}s` : `${v}`);

export function MetricsPage() {
  const [range, setRange] = useState<Range>('1h');
  const throughput = useThroughput(range);
  const durations = useDurations(range);
  const byType = useDurationsByType(range);
  const depth = useQueueDepth(range);
  const workers = useWorkerActivity(range);
  const latency = useApiLatency(range);

  const tp = throughput.data?.points ?? [];
  const bucketMin = (throughput.data?.bucketSeconds ?? 60) / 60;
  const failureRate = tp.map((p) => {
    const total = Number(p.succeeded) + Number(p.failed);
    return { t: p.t, failureRate: total ? Math.round((Number(p.failed) / total) * 1000) / 10 : null, successRate: p.successRate };
  });

  return (
    <>
      <PageHeader
        title="Metrics"
        description="Charts are computed from PostgreSQL task records, queue samples in Redis, and latency measured at the API gateway."
        actions={<RangeSelect value={range} onChange={setRange} />}
      />
      <div className="grid gap-x-10 gap-y-10 lg:grid-cols-2">
        <ChartContainer
          title="Job throughput"
          unit={`attempts per ${bucketMin} min`}
          legend={[
            { label: 'Succeeded', color: chartTheme.colors.success },
            { label: 'Failed', color: chartTheme.colors.error },
          ]}
          loading={throughput.isPending}
          error={throughput.error}
          empty={!tp.some((p) => Number(p.succeeded) + Number(p.failed) > 0)}
        >
          <BarChart data={tp} barCategoryGap={2}>
            <CartesianGrid {...chartTheme.grid} />
            <XAxis dataKey="t" tickFormatter={timeTick} minTickGap={40} {...chartTheme.axis} />
            <YAxis allowDecimals={false} width={32} {...chartTheme.axis} />
            <Tooltip {...chartTheme.tooltip} cursor={{ fill: 'var(--elevated)' }} labelFormatter={tooltipTime} />
            <Bar dataKey="succeeded" name="Succeeded" stackId="a" fill={chartTheme.colors.success} isAnimationActive={false} />
            <Bar dataKey="failed" name="Failed" stackId="a" fill={chartTheme.colors.error} radius={[2, 2, 0, 0]} isAnimationActive={false} />
          </BarChart>
        </ChartContainer>

        <ChartContainer
          title="Success and failure rate"
          unit="% of attempts / settled tasks"
          legend={[
            { label: 'Task success', color: chartTheme.colors.success },
            { label: 'Attempt failure', color: chartTheme.colors.error },
          ]}
          loading={throughput.isPending}
          error={throughput.error}
          empty={!failureRate.some((p) => p.failureRate !== null)}
        >
          <LineChart data={failureRate}>
            <CartesianGrid {...chartTheme.grid} />
            <XAxis dataKey="t" tickFormatter={timeTick} minTickGap={40} {...chartTheme.axis} />
            <YAxis domain={[0, 100]} width={36} unit="%" {...chartTheme.axis} />
            <Tooltip {...chartTheme.tooltip} labelFormatter={tooltipTime} formatter={(v, n) => [`${v}%`, n]} />
            <Line type="monotone" dataKey="successRate" name="Task success" stroke={chartTheme.colors.success} strokeWidth={1.5} dot={false} connectNulls isAnimationActive={false} />
            <Line type="monotone" dataKey="failureRate" name="Attempt failure" stroke={chartTheme.colors.error} strokeWidth={1.5} dot={false} connectNulls isAnimationActive={false} />
          </LineChart>
        </ChartContainer>

        <ChartContainer
          title="Job execution duration"
          unit="ms, successful attempts"
          legend={[
            { label: 'Average', color: chartTheme.colors.accent },
            { label: 'p95', color: chartTheme.colors.warning },
          ]}
          loading={durations.isPending}
          error={durations.error}
          empty={!durations.data?.points.some((p) => p.avgMs !== null)}
        >
          <LineChart data={durations.data?.points ?? []}>
            <CartesianGrid {...chartTheme.grid} />
            <XAxis dataKey="t" tickFormatter={timeTick} minTickGap={40} {...chartTheme.axis} />
            <YAxis width={40} tickFormatter={msTick} {...chartTheme.axis} />
            <Tooltip {...chartTheme.tooltip} labelFormatter={tooltipTime} formatter={(v, n) => [`${v} ms`, n]} />
            <Line type="monotone" dataKey="avgMs" name="Average" stroke={chartTheme.colors.accent} strokeWidth={1.5} dot={false} connectNulls isAnimationActive={false} />
            <Line type="monotone" dataKey="p95Ms" name="p95" stroke={chartTheme.colors.warning} strokeWidth={1.25} strokeDasharray="4 3" dot={false} connectNulls isAnimationActive={false} />
          </LineChart>
        </ChartContainer>

        <ChartContainer
          title="Duration by task type"
          unit="ms, successful attempts in range"
          legend={[
            { label: 'Average', color: chartTheme.colors.accent },
            { label: 'p95', color: chartTheme.colors.muted },
          ]}
          loading={byType.isPending}
          error={byType.error}
          empty={!byType.data?.data.length}
        >
          <BarChart data={(byType.data?.data ?? []).map((d) => ({ ...d, label: TASK_TYPE_LABELS[d.type] }))} layout="vertical" barGap={2} margin={{ left: 8 }}>
            <CartesianGrid {...chartTheme.grid} horizontal={false} vertical />
            <XAxis type="number" tickFormatter={msTick} {...chartTheme.axis} />
            <YAxis type="category" dataKey="label" width={110} {...chartTheme.axis} fontFamily="var(--font-sans)" />
            <Tooltip {...chartTheme.tooltip} cursor={{ fill: 'var(--elevated)' }} formatter={(v, n) => [`${v} ms`, n]} />
            <Bar dataKey="avgMs" name="Average" fill={chartTheme.colors.accent} barSize={8} isAnimationActive={false} />
            <Bar dataKey="p95Ms" name="p95" fill={chartTheme.colors.muted} barSize={8} isAnimationActive={false} />
          </BarChart>
        </ChartContainer>

        <ChartContainer
          title="Queue depth"
          unit="waiting jobs (max per bucket)"
          legend={[
            { label: 'standard', color: chartTheme.colors.accent },
            { label: 'compute', color: chartTheme.colors.warning },
          ]}
          loading={depth.isPending}
          error={depth.error}
          empty={!depth.data?.points.some((p) => p.standardWaiting !== null || p.computeWaiting !== null)}
        >
          <LineChart data={depth.data?.points ?? []}>
            <CartesianGrid {...chartTheme.grid} />
            <XAxis dataKey="t" tickFormatter={timeTick} minTickGap={40} {...chartTheme.axis} />
            <YAxis allowDecimals={false} width={32} {...chartTheme.axis} />
            <Tooltip {...chartTheme.tooltip} labelFormatter={tooltipTime} />
            <Line type="stepAfter" dataKey="standardWaiting" name="standard" stroke={chartTheme.colors.accent} strokeWidth={1.5} dot={false} connectNulls isAnimationActive={false} />
            <Line type="stepAfter" dataKey="computeWaiting" name="compute" stroke={chartTheme.colors.warning} strokeWidth={1.5} dot={false} connectNulls isAnimationActive={false} />
          </LineChart>
        </ChartContainer>

        <ChartContainer
          title="Worker activity"
          unit="attempts per worker in range"
          legend={[
            { label: 'Succeeded', color: chartTheme.colors.success },
            { label: 'Failed / abandoned', color: chartTheme.colors.error },
          ]}
          loading={workers.isPending}
          error={workers.error}
          empty={!workers.data?.data.length}
        >
          <BarChart data={(workers.data?.data ?? []).map((w) => ({ ...w, label: w.workerId.slice(0, 14) }))} barGap={2} maxBarSize={56}>
            <CartesianGrid {...chartTheme.grid} />
            <XAxis dataKey="label" interval={0} {...chartTheme.axis} />
            <YAxis allowDecimals={false} width={32} {...chartTheme.axis} />
            <Tooltip {...chartTheme.tooltip} cursor={{ fill: 'var(--elevated)' }} />
            <Bar dataKey="succeeded" name="Succeeded" stackId="w" fill={chartTheme.colors.success} isAnimationActive={false} />
            <Bar dataKey="failed" name="Failed / abandoned" stackId="w" fill={chartTheme.colors.error} radius={[2, 2, 0, 0]} isAnimationActive={false} />
          </BarChart>
        </ChartContainer>

        <ChartContainer
          className="lg:col-span-2"
          title="API response time"
          unit="ms at the gateway, all /api/v1 routes"
          legend={[
            { label: 'Average', color: chartTheme.colors.accent },
            { label: 'p95 (estimated from histogram)', color: chartTheme.colors.warning },
          ]}
          loading={latency.isPending}
          error={latency.error}
          empty={!latency.data?.points.some((p) => p.avgMs !== null)}
        >
          <LineChart data={latency.data?.points ?? []}>
            <CartesianGrid {...chartTheme.grid} />
            <XAxis dataKey="t" tickFormatter={timeTick} minTickGap={50} {...chartTheme.axis} />
            <YAxis width={40} tickFormatter={msTick} {...chartTheme.axis} />
            <Tooltip {...chartTheme.tooltip} labelFormatter={tooltipTime} formatter={(v, n) => [n === 'Requests' ? v : `${v} ms`, n]} />
            <Line type="monotone" dataKey="avgMs" name="Average" stroke={chartTheme.colors.accent} strokeWidth={1.5} dot={false} connectNulls isAnimationActive={false} />
            <Line type="monotone" dataKey="p95Ms" name="p95" stroke={chartTheme.colors.warning} strokeWidth={1.25} strokeDasharray="4 3" dot={false} connectNulls isAnimationActive={false} />
          </LineChart>
        </ChartContainer>
      </div>
    </>
  );
}
