/**
 * Runs inside a worker_thread so that CPU-bound work never blocks the event
 * loop. The event loop must stay free to renew BullMQ job locks and send
 * heartbeats. The parent terminates this thread when the time limit is hit.
 */
import { createHash } from 'node:crypto';
import { parentPort, workerData } from 'node:worker_threads';
import type { BenchmarkAlgorithm } from '@taskflow/shared-types';

export interface BenchmarkThreadInput {
  algorithm: BenchmarkAlgorithm;
  size: number;
  iterations: number;
}

export type BenchmarkThreadMessage =
  | { kind: 'iteration'; index: number; durationMs: number }
  | { kind: 'done'; checksum: string; detail: Record<string, number | string>; iterationMs: number[] };

function primeSieve(limit: number) {
  const composite = new Uint8Array(limit + 1);
  let count = 0;
  let largest = 0;
  for (let i = 2; i <= limit; i += 1) {
    if (composite[i]) continue;
    count += 1;
    largest = i;
    for (let j = i * i; j <= limit; j += i) composite[j] = 1;
  }
  return { checksum: `${count}:${largest}`, detail: { primesFound: count, largestPrime: largest } };
}

function sha256Chain(rounds: number) {
  let digest = Buffer.from('taskflow-benchmark-seed');
  for (let i = 0; i < rounds; i += 1) digest = createHash('sha256').update(digest).digest();
  const hex = digest.toString('hex');
  return { checksum: hex, detail: { finalDigest: hex } };
}

/** Deterministic pseudo-random matrices (LCG) so that results are reproducible. */
function matrixMultiply(n: number) {
  let seed = 42;
  const next = () => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return (seed / 2_147_483_648) * 2 - 1;
  };
  const a = new Float64Array(n * n).map(next);
  const b = new Float64Array(n * n).map(next);
  const c = new Float64Array(n * n);
  for (let i = 0; i < n; i += 1) {
    for (let k = 0; k < n; k += 1) {
      const aik = a[i * n + k]!;
      for (let j = 0; j < n; j += 1) c[i * n + j]! += aik * b[k * n + j]!;
    }
  }
  let trace = 0;
  let sum = 0;
  for (let i = 0; i < n * n; i += 1) sum += c[i]!;
  for (let i = 0; i < n; i += 1) trace += c[i * n + i]!;
  return { checksum: `${trace.toFixed(6)}:${sum.toFixed(6)}`, detail: { trace: Number(trace.toFixed(6)), elementSum: Number(sum.toFixed(6)), flops: 2 * n ** 3 } };
}

const ALGORITHMS: Record<BenchmarkAlgorithm, (size: number) => { checksum: string; detail: Record<string, number | string> }> = {
  'prime-sieve': primeSieve,
  'sha256-chain': sha256Chain,
  'matrix-multiply': matrixMultiply,
};

if (parentPort) {
  const input = workerData as BenchmarkThreadInput;
  const run = ALGORITHMS[input.algorithm];
  const iterationMs: number[] = [];
  let last: ReturnType<typeof run> | null = null;
  for (let i = 0; i < input.iterations; i += 1) {
    const start = performance.now();
    last = run(input.size);
    const durationMs = performance.now() - start;
    iterationMs.push(durationMs);
    parentPort.postMessage({ kind: 'iteration', index: i, durationMs } satisfies BenchmarkThreadMessage);
  }
  parentPort.postMessage({ kind: 'done', checksum: last!.checksum, detail: last!.detail, iterationMs } satisfies BenchmarkThreadMessage);
}
