import type { ReactNode } from 'react';
import { ResponsiveContainer } from 'recharts';
import { cn } from '@/lib/utils';
import { formatClock } from '@/lib/format';
import { ErrorState, EmptyState } from './States';

/**
 * Frame for a chart: title, unit, optional legend and controls, and loading /
 * error / empty handling, so individual charts only describe their series.
 */
export function ChartContainer({
  title,
  unit,
  legend,
  actions,
  height = 200,
  loading,
  error,
  empty,
  onRetry,
  children,
  className,
}: {
  title: string;
  unit?: string;
  legend?: Array<{ label: string; color: string; dashed?: boolean }>;
  actions?: ReactNode;
  height?: number;
  loading?: boolean;
  error?: unknown;
  empty?: boolean;
  onRetry?: () => void;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn('flex min-w-0 flex-col gap-3', className)} aria-label={title}>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-baseline gap-2">
          <h3 className="text-sm font-medium text-fg">{title}</h3>
          {unit ? <span className="text-2xs text-fg-3">{unit}</span> : null}
        </div>
        <div className="flex items-center gap-3">
          {legend?.map((l) => (
            <span key={l.label} className="inline-flex items-center gap-1.5 text-2xs text-fg-2">
              <span aria-hidden className="h-0.5 w-3 rounded-full" style={{ background: l.color, opacity: l.dashed ? 0.6 : 1 }} />
              {l.label}
            </span>
          ))}
          {actions}
        </div>
      </header>
      <div style={{ height }} className="min-w-0">
        {loading ? (
          <div className="tf-skeleton h-full rounded-md opacity-60" />
        ) : error ? (
          <ErrorState error={error} onRetry={onRetry} className="h-full py-0" />
        ) : empty ? (
          <EmptyState title="No data in this range" description="Activity appears here once jobs run." className="h-full py-0" />
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            {children as never}
          </ResponsiveContainer>
        )}
      </div>
    </section>
  );
}

/** Shared Recharts styling so every chart reads the same. */
export const chartTheme = {
  grid: { stroke: 'var(--chart-grid)', strokeDasharray: '0', vertical: false },
  axis: { stroke: 'var(--text-3)', fontSize: 11, tickLine: false, axisLine: false, fontFamily: 'var(--font-mono)' },
  tooltip: {
    contentStyle: { background: 'var(--elevated)', border: '1px solid var(--border)', borderRadius: 6, fontSize: 12, color: 'var(--text)', padding: '6px 10px' },
    labelStyle: { color: 'var(--text-2)', marginBottom: 2, fontFamily: 'var(--font-mono)', fontSize: 11 },
    itemStyle: { padding: 0 },
    cursor: { stroke: 'var(--border-strong)', strokeWidth: 1 },
  },
  colors: {
    accent: 'var(--accent)',
    success: 'var(--success)',
    error: 'var(--error)',
    warning: 'var(--warning)',
    muted: 'var(--text-3)',
  },
};

export const timeTick = (v: string) => formatClock(v);
export const tooltipTime = (v: unknown) => (typeof v === 'string' ? new Date(v).toLocaleString('en-GB', { hour12: false }) : String(v));
