import type { TaskStatus, WorkerDto } from '@taskflow/shared-types';
import { cn } from '@/lib/utils';

type Tone = 'neutral' | 'accent' | 'success' | 'warning' | 'error' | 'muted';

const TONE_DOT: Record<Tone, string> = {
  neutral: 'bg-fg-2',
  accent: 'bg-accent',
  success: 'bg-success',
  warning: 'bg-warning',
  error: 'bg-error',
  muted: 'bg-fg-3',
};
const TONE_TEXT: Record<Tone, string> = {
  neutral: 'text-fg-2',
  accent: 'text-accent',
  success: 'text-success',
  warning: 'text-warning',
  error: 'text-error',
  muted: 'text-fg-3',
};

const TASK_TONE: Record<TaskStatus, Tone> = {
  PENDING: 'neutral',
  PROCESSING: 'accent',
  COMPLETED: 'success',
  FAILED: 'error',
  CANCELLED: 'muted',
};

const TASK_LABEL: Record<TaskStatus, string> = {
  PENDING: 'Pending',
  PROCESSING: 'Processing',
  COMPLETED: 'Completed',
  FAILED: 'Failed',
  CANCELLED: 'Cancelled',
};

export function StatusDot({ tone, pulse, className }: { tone: Tone; pulse?: boolean; className?: string }) {
  return <span aria-hidden className={cn('inline-block size-1.5 shrink-0 rounded-full', TONE_DOT[tone], pulse && 'tf-pulse', className)} />;
}

/** Status as a dot plus a label: colour is never the only signal. */
export function StatusIndicator({ tone, label, pulse, className }: { tone: Tone; label: string; pulse?: boolean; className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-1.5 text-xs font-medium', TONE_TEXT[tone], className)}>
      <StatusDot tone={tone} pulse={pulse} />
      {label}
    </span>
  );
}

export function TaskStatusIndicator({ status }: { status: TaskStatus }) {
  return <StatusIndicator tone={TASK_TONE[status]} label={TASK_LABEL[status]} pulse={status === 'PROCESSING'} />;
}

export const WORKER_TONE: Record<WorkerDto['status'], Tone> = {
  starting: 'neutral',
  idle: 'success',
  busy: 'accent',
  draining: 'warning',
  stopped: 'muted',
  unresponsive: 'error',
};

export { TASK_TONE, TASK_LABEL, type Tone };
