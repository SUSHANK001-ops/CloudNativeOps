import {
  ERROR_CODES,
  INTERNAL_TOKEN_HEADER,
  type CompleteAttemptRequest,
  type FailAttemptRequest,
  type ProgressRequest,
  type StartAttemptRequest,
  type StartAttemptResponse,
  type TaskStatus,
} from '@taskflow/shared-types';

export class TaskServiceError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'TaskServiceError';
  }
  get isStaleAttempt(): boolean {
    return this.status === 409 && this.code === ERROR_CODES.STALE_ATTEMPT;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Client for task-service's internal lifecycle API. Network errors and 5xx
 * responses are retried with backoff. Every endpoint is idempotent, so a
 * retried request cannot apply the same change twice.
 */
export class TaskServiceClient {
  constructor(
    private readonly baseUrl: string,
    private readonly token: string,
    private readonly options: { retries?: number; timeoutMs?: number } = {},
  ) {}

  private async call<T>(path: string, body: unknown, requestId: string): Promise<T> {
    const retries = this.options.retries ?? 4;
    let lastError: unknown;
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      try {
        const res = await fetch(`${this.baseUrl}${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', [INTERNAL_TOKEN_HEADER]: this.token, 'x-request-id': requestId },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(this.options.timeoutMs ?? 15_000),
        });
        if (res.status === 204) return undefined as T;
        const text = await res.text();
        const json = text ? (JSON.parse(text) as unknown) : undefined;
        if (res.ok) return json as T;
        const err = (json as { error?: { code?: string; message?: string } } | undefined)?.error;
        const failure = new TaskServiceError(res.status, err?.code ?? 'UNKNOWN', err?.message ?? `task-service responded ${res.status}`);
        if (res.status < 500) throw failure;
        lastError = failure;
      } catch (err) {
        if (err instanceof TaskServiceError && err.status < 500) throw err;
        lastError = err;
      }
      if (attempt < retries) await sleep(Math.min(8000, 250 * 2 ** attempt));
    }
    throw lastError;
  }

  start(taskId: string, req: StartAttemptRequest, requestId: string) {
    return this.call<StartAttemptResponse>(`/internal/tasks/${taskId}/start`, req, requestId);
  }
  progress(taskId: string, req: ProgressRequest, requestId: string) {
    return this.call<void>(`/internal/tasks/${taskId}/progress`, req, requestId);
  }
  complete(taskId: string, req: CompleteAttemptRequest, requestId: string) {
    return this.call<void>(`/internal/tasks/${taskId}/complete`, req, requestId);
  }
  fail(taskId: string, req: FailAttemptRequest, requestId: string) {
    return this.call<{ status: TaskStatus }>(`/internal/tasks/${taskId}/fail`, req, requestId);
  }
}
