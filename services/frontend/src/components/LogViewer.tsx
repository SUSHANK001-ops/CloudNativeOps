import type { TaskEventDto } from '@taskflow/shared-types';
import { cn } from '@/lib/utils';

const LEVEL: Partial<Record<TaskEventDto['type'], { label: string; className: string }>> = {
  FAILED: { label: 'ERROR', className: 'text-error' },
  WORKER_LOST: { label: 'ERROR', className: 'text-error' },
  RETRY_SCHEDULED: { label: 'WARN ', className: 'text-warning' },
  ATTEMPT_ABANDONED: { label: 'WARN ', className: 'text-warning' },
  REQUEUED: { label: 'WARN ', className: 'text-warning' },
};

/** Monospace, log-style rendering of task events, oldest first. */
export function LogViewer({ events, className }: { events: TaskEventDto[]; className?: string }) {
  return (
    <div role="log" aria-label="Task event log" className={cn('max-h-[480px] overflow-auto rounded-md border border-border bg-bg py-2 font-mono text-xs leading-5', className)}>
      {events.map((e) => {
        const level = LEVEL[e.type] ?? { label: 'INFO ', className: 'text-fg-3' };
        return (
          <div key={e.id} className="flex gap-3 whitespace-pre-wrap px-3 hover:bg-elevated/60">
            <span className="tnum shrink-0 text-fg-3">{e.createdAt.replace('T', ' ').slice(0, 23)}</span>
            <span className={cn('shrink-0', level.className)}>{level.label}</span>
            <span className="shrink-0 text-fg-2">{e.type.padEnd(17)}</span>
            <span className="min-w-0 break-words text-fg">{e.message}</span>
          </div>
        );
      })}
    </div>
  );
}
