import type { TaskEventDto, TaskEventType } from '@taskflow/shared-types';
import { Link } from 'react-router';
import { formatDateTime, formatRelative, shortId } from '@/lib/format';
import { StatusDot, type Tone } from './StatusIndicator';

const EVENT_TONE: Record<TaskEventType, Tone> = {
  CREATED: 'neutral',
  ENQUEUED: 'neutral',
  STARTED: 'accent',
  ATTEMPT_ABANDONED: 'warning',
  RETRY_SCHEDULED: 'warning',
  COMPLETED: 'success',
  FAILED: 'error',
  CANCELLED: 'muted',
  RETRY_REQUESTED: 'accent',
  REQUEUED: 'warning',
  WORKER_LOST: 'error',
};

export const eventLabel = (t: TaskEventType) => t.toLowerCase().replace(/_/g, ' ');

export interface TimelineEvent extends TaskEventDto {
  taskName?: string | null;
}

/** Vertical event list. `showTask` adds a link to the task, for cross-task feeds. */
export function ActivityTimeline({ events, showTask, relative }: { events: TimelineEvent[]; showTask?: boolean; relative?: boolean }) {
  return (
    <ol className="relative flex flex-col">
      {events.map((e, i) => (
        <li key={e.id} className="relative flex gap-3 pb-3.5 last:pb-0">
          {i < events.length - 1 ? <span aria-hidden className="absolute left-[3px] top-3 h-full w-px bg-border" /> : null}
          <StatusDot tone={EVENT_TONE[e.type]} className="mt-1.5" />
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-xs font-medium capitalize text-fg">{eventLabel(e.type)}</span>
              <time className="tnum shrink-0 font-mono text-2xs text-fg-3" dateTime={e.createdAt} title={formatDateTime(e.createdAt)}>
                {relative ? formatRelative(e.createdAt) : formatDateTime(e.createdAt)}
              </time>
            </div>
            <p className="mt-0.5 break-words text-xs text-fg-2">{e.message}</p>
            {showTask ? (
              <Link to={`/tasks/${e.taskId}`} className="mt-0.5 inline-block font-mono text-2xs text-fg-3 hover:text-accent">
                {e.taskName ? `${e.taskName} · ` : ''}
                {shortId(e.taskId)}
              </Link>
            ) : null}
          </div>
        </li>
      ))}
    </ol>
  );
}
