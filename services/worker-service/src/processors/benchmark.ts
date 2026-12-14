import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { LIMITS, cpuBenchmarkInputSchema } from '@taskflow/shared-types';
import { PermanentJobError, TransientJobError } from '../errors';
import type { ProcessorContext, ProcessorOutput } from './types';
import type { BenchmarkThreadInput, BenchmarkThreadMessage } from './benchmark-thread';

const isTs = __filename.endsWith('.ts');
const THREAD_FILE = path.join(__dirname, `benchmark-thread.${isTs ? 'ts' : 'js'}`);

export interface BenchmarkOptions {
  timeLimitMs?: number;
}

export async function processBenchmark(rawInput: unknown, ctx: ProcessorContext, options: BenchmarkOptions = {}): Promise<ProcessorOutput> {
  const parsed = cpuBenchmarkInputSchema.safeParse(rawInput);
  if (!parsed.success) throw new PermanentJobError('INVALID_INPUT', parsed.error.issues.map((i) => i.message).join('; '));
  const input = parsed.data;

  // Fault injection: deterministic transient failures to exercise the retry path.
  if (input.failFirstAttempts >= ctx.attemptNumber) {
    throw new TransientJobError('INJECTED_FAULT', `Injected transient fault on attempt ${ctx.attemptNumber} of the first ${input.failFirstAttempts}`);
  }

  const timeLimitMs = options.timeLimitMs ?? LIMITS.benchmarkMaxDurationMs;
  ctx.progress(2, `Running ${input.algorithm}`);
  const started = performance.now();

  const result = await new Promise<Extract<BenchmarkThreadMessage, { kind: 'done' }>>((resolve, reject) => {
    const thread = new Worker(THREAD_FILE, {
      workerData: { algorithm: input.algorithm, size: input.size, iterations: input.iterations } satisfies BenchmarkThreadInput,
      resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 32 },
      execArgv: isTs ? ['--import', 'tsx'] : [],
    });
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ctx.signal.removeEventListener('abort', onAbort);
      fn();
    };
    const timer = setTimeout(() => {
      void thread.terminate();
      finish(() => reject(new PermanentJobError('EXECUTION_LIMIT_EXCEEDED', `Benchmark exceeded the ${timeLimitMs} ms execution limit`)));
    }, timeLimitMs);
    const onAbort = () => {
      void thread.terminate();
      finish(() => reject(new TransientJobError('WORKER_SHUTDOWN', 'Worker stopped before the benchmark finished')));
    };
    ctx.signal.addEventListener('abort', onAbort);

    thread.on('message', (msg: BenchmarkThreadMessage) => {
      if (msg.kind === 'iteration') {
        ctx.progress(2 + Math.round(((msg.index + 1) / input.iterations) * 95), `Iteration ${msg.index + 1} of ${input.iterations}`);
      } else {
        finish(() => resolve(msg));
        void thread.terminate();
      }
    });
    thread.on('error', (err) => {
      const oom = /memory/i.test(err.message);
      finish(() => reject(oom ? new PermanentJobError('MEMORY_LIMIT_EXCEEDED', 'Benchmark exceeded the memory limit') : err));
    });
    thread.on('exit', (code) => {
      finish(() => reject(new Error(`Benchmark thread exited with code ${code}`)));
    });
  });

  const totalMs = performance.now() - started;
  const iterations = result.iterationMs.map((ms) => Math.round(ms * 100) / 100);
  const sorted = [...iterations].sort((a, b) => a - b);
  return {
    summary: {
      kind: 'benchmark-report',
      algorithm: input.algorithm,
      size: input.size,
      iterations: input.iterations,
      checksum: result.checksum,
      result: result.detail,
      iterationMs: iterations,
      minMs: sorted[0],
      maxMs: sorted.at(-1),
      meanMs: Math.round((iterations.reduce((a, b) => a + b, 0) / iterations.length) * 100) / 100,
      totalMs: Math.round(totalMs * 100) / 100,
      host: { cpuModel: os.cpus()[0]?.model ?? 'unknown', logicalCpus: os.cpus().length, nodeVersion: process.version },
    },
  };
}
