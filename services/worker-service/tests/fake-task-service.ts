import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import express from 'express';
import type { Server } from 'node:http';
import { INTERNAL_TOKEN_HEADER, buildJobId, type TaskType } from '@taskflow/shared-types';

export interface FakeTask {
  id: string;
  type: TaskType;
  input: unknown;
  status: 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'FAILED' | 'CANCELLED';
  enqueueSequence: number;
  attemptCount: number;
  currentAttemptId: string | null;
  workers: string[];
  progress: number[];
  results: unknown[];
  failures: Array<{ errorCode: string; willRetry: boolean; nextRetryDelayMs?: number }>;
}

/**
 * In-process stand-in for task-service's internal API. It applies the same
 * attempt rules (current attempt only, idempotent completion) so that worker
 * behaviour can be tested against real BullMQ/Redis without PostgreSQL.
 */
export async function startFakeTaskService(token: string) {
  const tasks = new Map<string, FakeTask>();
  const app = express();
  app.use(express.json({ limit: '20mb' }));
  app.use((req, res, next) => (req.header(INTERNAL_TOKEN_HEADER) === token ? next() : res.status(401).json({ error: { code: 'UNAUTHENTICATED' } })));

  const stale = (res: express.Response) => res.status(409).json({ error: { code: 'STALE_ATTEMPT', message: 'stale' } });

  app.post('/internal/tasks/:id/start', (req, res) => {
    const task = tasks.get(req.params.id);
    if (!task) return res.json({ proceed: false, reason: 'task_not_found' });
    if (req.body.bullJobId !== buildJobId(task.id, task.enqueueSequence)) return res.json({ proceed: false, reason: 'superseded_job' });
    if (task.status !== 'PENDING' && task.status !== 'PROCESSING') return res.json({ proceed: false, reason: `task_${task.status.toLowerCase()}` });
    task.status = 'PROCESSING';
    task.attemptCount += 1;
    task.currentAttemptId = randomUUID();
    task.workers.push(req.body.workerId);
    res.json({ proceed: true, attemptId: task.currentAttemptId, attemptNumber: task.attemptCount, type: task.type, input: task.input });
  });
  app.post('/internal/tasks/:id/progress', (req, res) => {
    const task = tasks.get(req.params.id)!;
    if (task.status !== 'PROCESSING' || task.currentAttemptId !== req.body.attemptId) return stale(res);
    task.progress.push(req.body.progress);
    res.status(204).end();
  });
  app.post('/internal/tasks/:id/complete', (req, res) => {
    const task = tasks.get(req.params.id)!;
    if (task.status !== 'PROCESSING' || task.currentAttemptId !== req.body.attemptId) return stale(res);
    task.status = 'COMPLETED';
    task.results.push(req.body.summary);
    res.status(204).end();
  });
  app.post('/internal/tasks/:id/fail', (req, res) => {
    const task = tasks.get(req.params.id)!;
    if (task.status !== 'PROCESSING' || task.currentAttemptId !== req.body.attemptId) return stale(res);
    task.status = req.body.willRetry ? 'PENDING' : 'FAILED';
    task.failures.push({ errorCode: req.body.errorCode, willRetry: req.body.willRetry, nextRetryDelayMs: req.body.nextRetryDelayMs });
    res.json({ status: task.status });
  });

  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    url,
    tasks,
    add(type: TaskType, input: unknown): FakeTask {
      const task: FakeTask = {
        id: randomUUID(), type, input, status: 'PENDING', enqueueSequence: 1, attemptCount: 0, currentAttemptId: null,
        workers: [], progress: [], results: [], failures: [],
      };
      tasks.set(task.id, task);
      return task;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
