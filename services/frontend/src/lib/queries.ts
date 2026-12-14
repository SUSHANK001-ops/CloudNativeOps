import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { isSettled, type TaskDetailDto } from '@taskflow/shared-types';
import { toast } from 'sonner';
import { api, ApiError, type Range, type TaskListParams } from './api';
import { useAuth } from './auth';

/** Admins see platform-wide figures; everyone else sees their own tasks. */
export function useScope(): 'mine' | 'all' {
  const { user } = useAuth();
  return user?.role === 'ADMIN' ? 'all' : 'mine';
}

const LIVE = 5_000;

export const useStats = () => {
  const scope = useScope();
  return useQuery({ queryKey: ['stats', scope], queryFn: () => api.stats(scope), refetchInterval: LIVE });
};

export const useRecentEvents = (limit = 12) => {
  const scope = useScope();
  return useQuery({ queryKey: ['events', 'recent', scope, limit], queryFn: () => api.recentEvents(scope, limit), refetchInterval: LIVE });
};

export const useTasks = (params: TaskListParams) =>
  useQuery({ queryKey: ['tasks', params], queryFn: () => api.tasks(params), placeholderData: keepPreviousData, refetchInterval: LIVE });

/** Polls quickly while the task is still moving, then stops. */
export const useTask = (id: string) =>
  useQuery({
    queryKey: ['task', id],
    queryFn: () => api.task(id),
    refetchInterval: (q) => (q.state.data && isSettled(q.state.data.status) ? false : 1500),
  });

export const useAttempts = (id: string, live: boolean) =>
  useQuery({ queryKey: ['task', id, 'attempts'], queryFn: () => api.attempts(id), refetchInterval: live ? 2000 : false });
export const useEvents = (id: string, live: boolean) =>
  useQuery({ queryKey: ['task', id, 'events'], queryFn: () => api.events(id), refetchInterval: live ? 2000 : false });
export const useResult = (id: string, enabled: boolean) =>
  useQuery({ queryKey: ['task', id, 'result'], queryFn: () => api.result(id), enabled, retry: false });

export const useQueues = () => useQuery({ queryKey: ['queues'], queryFn: api.queues, refetchInterval: LIVE });
export const useWorkers = () => useQuery({ queryKey: ['workers'], queryFn: api.workers, refetchInterval: LIVE });

export const useThroughput = (range: Range) => useQuery({ queryKey: ['metrics', 'throughput', range], queryFn: () => api.throughput(range), refetchInterval: 15_000 });
export const useDurations = (range: Range) => useQuery({ queryKey: ['metrics', 'durations', range], queryFn: () => api.durations(range), refetchInterval: 15_000 });
export const useDurationsByType = (range: Range) =>
  useQuery({ queryKey: ['metrics', 'durations-by-type', range], queryFn: () => api.durationsByType(range), refetchInterval: 30_000 });
export const useQueueDepth = (range: Range) => useQuery({ queryKey: ['metrics', 'queue-depth', range], queryFn: () => api.queueDepth(range), refetchInterval: 15_000 });
export const useWorkerActivity = (range: Range) =>
  useQuery({ queryKey: ['metrics', 'worker-activity', range], queryFn: () => api.workerActivity(range), refetchInterval: 30_000 });
export const useApiLatency = (range: Range) => useQuery({ queryKey: ['metrics', 'api-latency', range], queryFn: () => api.apiLatency(range), refetchInterval: 15_000 });

function errorMessage(err: unknown) {
  return err instanceof ApiError ? err.message : 'Request failed';
}

export function useTaskAction(kind: 'cancel' | 'retry') {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => (kind === 'cancel' ? api.cancelTask(id) : api.retryTask(id)),
    onSuccess: (task: TaskDetailDto) => {
      qc.setQueryData(['task', task.id], task);
      void qc.invalidateQueries({ queryKey: ['tasks'] });
      void qc.invalidateQueries({ queryKey: ['task', task.id] });
      void qc.invalidateQueries({ queryKey: ['stats'] });
      toast.success(kind === 'cancel' ? 'Task cancelled' : 'Task re-queued');
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
}
