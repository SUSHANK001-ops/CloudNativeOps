import type {
  ApiErrorBody,
  AuthResponse,
  CreateTaskRequest,
  Paginated,
  QueueStatsDto,
  SessionDto,
  TaskAttemptDto,
  TaskDetailDto,
  TaskEventDto,
  TaskResultDto,
  TaskStatsDto,
  TaskSummaryDto,
  TaskType,
  TimeSeriesResponse,
  UserDto,
  WorkerDto,
} from '@taskflow/shared-types';

const BASE = '/api/v1';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
    readonly requestId?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/**
 * The access token lives only in memory. The refresh token is an HttpOnly
 * cookie scoped to /api/v1/auth, so page scripts can never read it.
 */
let accessToken: string | null = null;
let refreshing: Promise<AuthResponse | null> | null = null;
let onSessionChange: ((auth: AuthResponse | null) => void) | null = null;

export function setSessionListener(fn: (auth: AuthResponse | null) => void) {
  onSessionChange = fn;
}
export function setAccessToken(token: string | null) {
  accessToken = token;
}

async function parseError(res: Response): Promise<ApiError> {
  let body: ApiErrorBody | undefined;
  try {
    body = (await res.json()) as ApiErrorBody;
  } catch {
    /* non-JSON error */
  }
  return new ApiError(
    res.status,
    body?.error?.code ?? `HTTP_${res.status}`,
    body?.error?.message ?? res.statusText ?? 'Request failed',
    body?.error?.details,
    body?.error?.requestId ?? res.headers.get('x-request-id') ?? undefined,
  );
}

/** Single-flight refresh: concurrent 401s share one rotation request. */
export function refreshSession(): Promise<AuthResponse | null> {
  refreshing ??= (async () => {
    try {
      const res = await fetch(`${BASE}/auth/refresh`, { method: 'POST', credentials: 'same-origin' });
      if (!res.ok) {
        accessToken = null;
        onSessionChange?.(null);
        return null;
      }
      const auth = (await res.json()) as AuthResponse;
      accessToken = auth.accessToken;
      onSessionChange?.(auth);
      return auth;
    } catch {
      return null;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

interface RequestOptions {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  raw?: boolean;
}

export async function request<T>(path: string, options: RequestOptions = {}, retried = false): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json', ...options.headers };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;

  const res = await fetch(`${BASE}${path}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    credentials: 'same-origin',
    signal: options.signal,
  });

  if (res.status === 401 && !retried && !path.startsWith('/auth/')) {
    const refreshed = await refreshSession();
    if (refreshed) return request<T>(path, options, true);
  }
  if (!res.ok) throw await parseError(res);
  if (options.raw) return res as unknown as T;
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export type Range = '15m' | '1h' | '6h' | '24h';

export interface TaskListParams {
  page: number;
  pageSize: number;
  status?: string[];
  type?: TaskType;
  q?: string;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
  scope?: 'mine' | 'all';
}

const qs = (params: Record<string, string | number | undefined>) => {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') s.set(k, String(v));
  const str = s.toString();
  return str ? `?${str}` : '';
};

export type RecentEvent = TaskEventDto & { taskType: TaskType; taskName: string | null };

export const api = {
  login: (email: string, password: string) => request<AuthResponse>('/auth/login', { method: 'POST', body: { email, password } }),
  register: (email: string, password: string, displayName: string) =>
    request<AuthResponse>('/auth/register', { method: 'POST', body: { email, password, displayName } }),
  logout: () => request<void>('/auth/logout', { method: 'POST' }),
  logoutAll: () => request<void>('/auth/logout-all', { method: 'POST' }),
  sessions: () => request<{ data: SessionDto[] }>('/auth/sessions'),
  me: () => request<UserDto>('/users/me'),
  updateProfile: (displayName: string) => request<UserDto>('/users/me', { method: 'PATCH', body: { displayName } }),
  changePassword: (currentPassword: string, newPassword: string) =>
    request<AuthResponse>('/users/me/password', { method: 'POST', body: { currentPassword, newPassword } }),

  tasks: (p: TaskListParams) =>
    request<Paginated<TaskSummaryDto>>(
      `/tasks${qs({ page: p.page, pageSize: p.pageSize, status: p.status?.join(','), type: p.type, q: p.q, sortBy: p.sortBy, sortOrder: p.sortOrder, scope: p.scope })}`,
    ),
  task: (id: string) => request<TaskDetailDto>(`/tasks/${id}`),
  attempts: (id: string) => request<{ data: TaskAttemptDto[] }>(`/tasks/${id}/attempts`),
  events: (id: string) => request<{ data: TaskEventDto[] }>(`/tasks/${id}/events`),
  result: (id: string) => request<TaskResultDto>(`/tasks/${id}/result`),
  createTask: (body: CreateTaskRequest, idempotencyKey: string) =>
    request<TaskDetailDto>('/tasks', { method: 'POST', body, headers: { 'Idempotency-Key': idempotencyKey } }),
  cancelTask: (id: string) => request<TaskDetailDto>(`/tasks/${id}/cancel`, { method: 'POST' }),
  retryTask: (id: string) => request<TaskDetailDto>(`/tasks/${id}/retry`, { method: 'POST' }),
  stats: (scope: 'mine' | 'all') => request<TaskStatsDto>(`/tasks/stats${qs({ scope })}`),
  recentEvents: (scope: 'mine' | 'all', limit = 12) => request<{ data: RecentEvent[] }>(`/tasks/events/recent${qs({ scope, limit })}`),

  queues: () => request<{ data: QueueStatsDto[] }>('/queues'),
  workers: () => request<{ data: WorkerDto[] }>('/workers'),
  throughput: (range: Range) => request<TimeSeriesResponse>(`/metrics/throughput?range=${range}`),
  durations: (range: Range) => request<TimeSeriesResponse>(`/metrics/durations?range=${range}`),
  durationsByType: (range: Range) =>
    request<{ range: string; data: Array<{ type: TaskType; avgMs: number; p95Ms: number; count: number }> }>(`/metrics/durations-by-type?range=${range}`),
  queueDepth: (range: Range) => request<TimeSeriesResponse>(`/metrics/queue-depth?range=${range}`),
  workerActivity: (range: Range) =>
    request<{ range: string; data: Array<{ workerId: string; succeeded: number; failed: number; avgMs: number | null }> }>(`/metrics/worker-activity?range=${range}`),
  apiLatency: (range: Range) => request<TimeSeriesResponse>(`/metrics/api-latency?range=${range}`),

  /** Downloads through fetch so the bearer token is sent; the browser never navigates to the file URL. */
  async download(id: string): Promise<void> {
    const res = await request<Response>(`/tasks/${id}/result/download`, { raw: true, headers: { Accept: '*/*' } });
    const disposition = res.headers.get('content-disposition') ?? '';
    const name = /filename="([^"]+)"/.exec(disposition)?.[1] ?? `result-${id}`;
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  },
};
