import { describe, expect, it } from 'vitest';
import { TASK_STATUSES, canTransition, canCancel, canRetry, isTerminal } from './index';
import { cpuBenchmarkInputSchema, createTaskRequestSchema, listTasksQuerySchema, pdfReportInputSchema } from './tasks';

describe('task state machine', () => {
  it('allows the documented transitions', () => {
    expect(canTransition('PENDING', 'PROCESSING')).toBe(true);
    expect(canTransition('PENDING', 'CANCELLED')).toBe(true);
    expect(canTransition('PROCESSING', 'COMPLETED')).toBe(true);
    expect(canTransition('PROCESSING', 'FAILED')).toBe(true);
    expect(canTransition('PROCESSING', 'PENDING')).toBe(true);
    expect(canTransition('FAILED', 'PENDING')).toBe(true);
  });

  it('rejects transitions out of terminal states', () => {
    for (const to of TASK_STATUSES) {
      expect(canTransition('COMPLETED', to)).toBe(false);
      expect(canTransition('CANCELLED', to)).toBe(false);
    }
  });

  it('rejects skipping processing', () => {
    expect(canTransition('PENDING', 'COMPLETED')).toBe(false);
    expect(canTransition('PENDING', 'FAILED')).toBe(false);
    expect(canTransition('FAILED', 'COMPLETED')).toBe(false);
  });

  it('exposes action helpers consistent with transitions', () => {
    expect(canCancel('PENDING')).toBe(true);
    expect(canCancel('PROCESSING')).toBe(false);
    expect(canRetry('FAILED')).toBe(true);
    expect(canRetry('COMPLETED')).toBe(false);
    expect(isTerminal('COMPLETED')).toBe(true);
    expect(isTerminal('FAILED')).toBe(false);
  });
});

describe('task input schemas', () => {
  it('rejects PDF rows whose width does not match the columns', () => {
    const result = pdfReportInputSchema.safeParse({ title: 'T', columns: ['a', 'b'], rows: [['x']] });
    expect(result.success).toBe(false);
  });

  it('enforces per-algorithm benchmark size limits', () => {
    expect(cpuBenchmarkInputSchema.safeParse({ algorithm: 'matrix-multiply', size: 401 }).success).toBe(false);
    expect(cpuBenchmarkInputSchema.safeParse({ algorithm: 'matrix-multiply', size: 128 }).success).toBe(true);
  });

  it('discriminates task requests by type', () => {
    const ok = createTaskRequestSchema.safeParse({ type: 'DATA_COMPRESSION', input: { content: 'hello' } });
    expect(ok.success).toBe(true);
    const wrong = createTaskRequestSchema.safeParse({ type: 'DATA_COMPRESSION', input: { csv: 'a,b' } });
    expect(wrong.success).toBe(false);
  });

  it('parses comma-separated status filters', () => {
    const parsed = listTasksQuerySchema.parse({ status: 'PENDING,FAILED' });
    expect(parsed.status).toEqual(['PENDING', 'FAILED']);
    expect(listTasksQuerySchema.safeParse({ status: 'BOGUS' }).success).toBe(false);
  });
});
