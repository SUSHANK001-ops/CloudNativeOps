import type { TaskStatus } from './tasks';

/**
 * The single definition of legal task state transitions. task-service enforces
 * it on every write. The frontend uses it to decide which actions to offer.
 *
 * PROCESSING -> PROCESSING happens when a stalled job is reclaimed by another
 * worker: the abandoned attempt is closed and a new attempt starts.
 * PROCESSING -> PENDING happens when an attempt fails and an automatic retry
 * is scheduled.
 */
export const TASK_TRANSITIONS: Readonly<Record<TaskStatus, readonly TaskStatus[]>> = {
  PENDING: ['PROCESSING', 'CANCELLED'],
  PROCESSING: ['COMPLETED', 'FAILED', 'PENDING', 'PROCESSING'],
  FAILED: ['PENDING'],
  COMPLETED: [],
  CANCELLED: [],
};

export const TERMINAL_STATUSES: readonly TaskStatus[] = ['COMPLETED', 'CANCELLED'];

export function canTransition(from: TaskStatus, to: TaskStatus): boolean {
  return TASK_TRANSITIONS[from].includes(to);
}

export function isTerminal(status: TaskStatus): boolean {
  return TERMINAL_STATUSES.includes(status);
}

/** A task is settled when no worker will touch it again without user action. */
export function isSettled(status: TaskStatus): boolean {
  return status === 'COMPLETED' || status === 'CANCELLED' || status === 'FAILED';
}

export const canCancel = (status: TaskStatus): boolean => status === 'PENDING';
export const canRetry = (status: TaskStatus): boolean => status === 'FAILED';
