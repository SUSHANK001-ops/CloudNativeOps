import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { PermanentJobError, TransientJobError } from '../src/errors';
import { processCsv } from '../src/processors/csv';
import { processCompression } from '../src/processors/compression';
import { processPdf } from '../src/processors/pdf';
import { processBenchmark } from '../src/processors/benchmark';
import type { ProcessorContext } from '../src/processors/types';

const ctx = (attemptNumber = 1): ProcessorContext & { updates: number[] } => {
  const updates: number[] = [];
  return { attemptNumber, signal: new AbortController().signal, progress: (p) => updates.push(p), updates };
};

describe('CSV processing', () => {
  const csv = 'id,name,score,active,joined\n1,Ann,9.5,true,2024-01-03\n2,Bo,,false,2024-02-11\n3,,7,true,2024-03-09\n4,Di,8.25,yes,';

  it('profiles columns, missing values and numeric statistics', async () => {
    const c = ctx();
    const { summary } = await processCsv({ csv }, c);
    expect(summary).toMatchObject({ rowCount: 4, columnCount: 5, missingCells: 3, completeRows: 1 });
    const cols = Object.fromEntries((summary.columns as Array<{ name: string }>).map((col) => [col.name, col]));
    expect(cols.id).toMatchObject({ inferredType: 'integer', missing: 0, numeric: { min: 1, max: 4, mean: 2.5, median: 2.5 } });
    expect(cols.score).toMatchObject({ inferredType: 'number', missing: 1, numeric: { count: 3, min: 7, max: 9.5 } });
    expect(cols.active).toMatchObject({ inferredType: 'boolean' });
    expect(cols.joined).toMatchObject({ inferredType: 'date', missing: 1 });
    expect(c.updates.at(-1)).toBeGreaterThanOrEqual(90);
  });

  it('validates against a declared schema', async () => {
    const { summary } = await processCsv(
      { csv, schema: [{ name: 'name', type: 'string', required: true }, { name: 'score', type: 'integer' }, { name: 'email', type: 'string' }] },
      ctx(),
    );
    const v = summary.schemaValidation as { valid: boolean; violationCount: number; violations: Array<{ column: string; row: number | null }> };
    expect(v.valid).toBe(false);
    // name missing on row 4 (file line), score 9.5 and 8.25 are not integers, email column absent.
    expect(v.violationCount).toBe(4);
    expect(v.violations).toContainEqual(expect.objectContaining({ column: 'email', row: null }));
    expect(v.violations).toContainEqual(expect.objectContaining({ column: 'name', row: 4 }));
  });

  it('fails permanently on malformed CSV', async () => {
    await expect(processCsv({ csv: 'a,b\n1,"unterminated\n2,3' }, ctx())).rejects.toBeInstanceOf(PermanentJobError);
    await expect(processCsv({ csv: 'a,a\n1,2' }, ctx())).rejects.toThrow(/duplicate column/);
    await expect(processCsv({ csv: 'a,b\n1,2,3' }, ctx())).rejects.toThrow(/Malformed CSV/);
  });

  it('supports other delimiters and header-less input', async () => {
    const { summary } = await processCsv({ csv: '1;2\n3;4', delimiter: ';', hasHeader: false }, ctx());
    expect(summary).toMatchObject({ rowCount: 2, columnCount: 2 });
    expect((summary.columns as Array<{ name: string }>)[0]!.name).toBe('column_1');
  });
});

describe('data compression', () => {
  it('produces a valid gzip artifact with accurate sizes', async () => {
    const content = JSON.stringify(Array.from({ length: 200 }, (_, i) => ({ i, label: 'repeated-value' })));
    const { summary, artifact } = await processCompression({ content, contentType: 'application/json', level: 9 }, ctx());
    const bytes = Buffer.from(artifact!.base64, 'base64');
    expect(gunzipSync(bytes).toString()).toBe(content);
    expect(summary).toMatchObject({ originalBytes: Buffer.byteLength(content), compressedBytes: bytes.length, roundTripVerified: true });
    expect(summary.compressionRatio as number).toBeLessThan(0.2);
    expect(artifact!.fileName).toBe('compressed-data.json.gz');
  });

  it('rejects content declared as JSON that does not parse', async () => {
    await expect(processCompression({ content: '{nope', contentType: 'application/json' }, ctx())).rejects.toMatchObject({ code: 'INVALID_JSON' });
  });
});

describe('PDF report generation', () => {
  it('renders a real multi-page PDF', async () => {
    const rows = Array.from({ length: 120 }, (_, i) => [`Region ${i}`, i * 10.5, i % 3 === 0 ? null : 'ok']);
    const { summary, artifact } = await processPdf(
      { title: 'Quarterly Throughput', description: 'Jobs per region', columns: ['Region', 'Jobs', 'State'], rows, summary: [{ label: 'Total', value: '120' }] },
      ctx(),
    );
    const pdf = Buffer.from(artifact!.base64, 'base64');
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.subarray(-6).toString()).toContain('%%EOF');
    expect(summary.pages as number).toBeGreaterThan(1);
    expect(summary).toMatchObject({ rowCount: 120, columnCount: 3 });
    expect(artifact!.fileName).toBe('quarterly-throughput.pdf');
  });

  it('rejects rows with the wrong number of cells', async () => {
    await expect(processPdf({ title: 'x', columns: ['a', 'b'], rows: [[1]] }, ctx())).rejects.toBeInstanceOf(PermanentJobError);
  });
});

describe('CPU benchmark', () => {
  it('computes deterministic results in a worker thread', async () => {
    const a = await processBenchmark({ algorithm: 'prime-sieve', size: 100_000, iterations: 2 }, ctx());
    expect(a.summary.result).toEqual({ primesFound: 9592, largestPrime: 99_991 });
    expect(a.summary.iterationMs).toHaveLength(2);

    const m1 = await processBenchmark({ algorithm: 'matrix-multiply', size: 32 }, ctx());
    const m2 = await processBenchmark({ algorithm: 'matrix-multiply', size: 32 }, ctx());
    expect(m1.summary.checksum).toBe(m2.summary.checksum);

    const s = await processBenchmark({ algorithm: 'sha256-chain', size: 1000 }, ctx());
    expect(s.summary.checksum).toMatch(/^[0-9a-f]{64}$/);
  });

  it('terminates work that exceeds the execution limit', async () => {
    await expect(processBenchmark({ algorithm: 'sha256-chain', size: 5_000_000, iterations: 10 }, ctx(), { timeLimitMs: 200 })).rejects.toMatchObject({
      code: 'EXECUTION_LIMIT_EXCEEDED',
    });
  });

  it('injects transient faults only for the configured attempts', async () => {
    await expect(processBenchmark({ algorithm: 'prime-sieve', size: 1000, failFirstAttempts: 2 }, ctx(2))).rejects.toBeInstanceOf(TransientJobError);
    await expect(processBenchmark({ algorithm: 'prime-sieve', size: 1000, failFirstAttempts: 2 }, ctx(3))).resolves.toBeDefined();
  });
});
