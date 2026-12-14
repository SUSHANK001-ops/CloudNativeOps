import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/**
 * A single figure with its label. Metrics sit in a shared strip separated by
 * rules rather than each in its own card.
 */
export function MetricDisplay({ label, value, detail, tone, loading }: { label: string; value: ReactNode; detail?: ReactNode; tone?: 'error' | 'success' | 'warning'; loading?: boolean }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 px-4 py-3.5 first:pl-0">
      <span className="truncate text-xs text-fg-2">{label}</span>
      {loading ? (
        <span className="tf-skeleton mt-1 h-7 w-16 rounded-sm" />
      ) : (
        <span
          className={cn(
            'tnum text-metric font-semibold leading-none tracking-tight text-fg',
            tone === 'error' && 'text-error',
            tone === 'success' && 'text-success',
            tone === 'warning' && 'text-warning',
          )}
        >
          {value}
        </span>
      )}
      {detail ? <span className="tnum truncate text-xs text-fg-3">{detail}</span> : null}
    </div>
  );
}

export function MetricStrip({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn('grid grid-cols-2 divide-border border-y border-border sm:grid-cols-3 lg:grid-cols-6 lg:divide-x [&>*]:border-border max-lg:[&>*]:border-b', className)}>
      {children}
    </div>
  );
}
