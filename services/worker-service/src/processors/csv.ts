import { parse } from 'csv-parse/sync';
import { LIMITS, csvProcessingInputSchema, type CsvColumnSpec } from '@taskflow/shared-types';
import { PermanentJobError } from '../errors';
import type { ProcessorContext, ProcessorOutput } from './types';

type InferredType = 'empty' | 'integer' | 'number' | 'boolean' | 'date' | 'string';

const INTEGER = /^[+-]?\d+$/;
const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
const BOOLEAN = /^(true|false|yes|no)$/i;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

function classify(value: string): Exclude<InferredType, 'empty'> {
  if (INTEGER.test(value)) return 'integer';
  if (NUMBER.test(value)) return 'number';
  if (BOOLEAN.test(value)) return 'boolean';
  if (ISO_DATE.test(value) && !Number.isNaN(Date.parse(value))) return 'date';
  return 'string';
}

function matchesType(value: string, type: CsvColumnSpec['type']): boolean {
  switch (type) {
    case 'string':
      return true;
    case 'integer':
      return INTEGER.test(value);
    case 'number':
      return NUMBER.test(value);
    case 'boolean':
      return BOOLEAN.test(value);
    case 'date':
      return ISO_DATE.test(value) && !Number.isNaN(Date.parse(value));
  }
}

function numericStats(values: number[]) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const sum = values.reduce((a, b) => a + b, 0);
  const mean = sum / values.length;
  const variance = values.reduce((acc, v) => acc + (v - mean) ** 2, 0) / values.length;
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  const round = (n: number) => Math.round(n * 1e6) / 1e6;
  return { count: values.length, min: sorted[0]!, max: sorted.at(-1)!, sum: round(sum), mean: round(mean), median: round(median), stddev: round(Math.sqrt(variance)) };
}

export async function processCsv(rawInput: unknown, ctx: ProcessorContext): Promise<ProcessorOutput> {
  const parsedInput = csvProcessingInputSchema.safeParse(rawInput);
  if (!parsedInput.success) throw new PermanentJobError('INVALID_INPUT', parsedInput.error.issues.map((i) => i.message).join('; '));
  const input = parsedInput.data;

  ctx.progress(5, 'Parsing CSV');
  let records: string[][];
  try {
    records = parse(input.csv, {
      delimiter: input.delimiter,
      skip_empty_lines: true,
      trim: true,
      bom: true,
      max_record_size: 64 * 1024,
      to: LIMITS.csvMaxRows + (input.hasHeader ? 1 : 0) + 1,
    }) as string[][];
  } catch (err) {
    const e = err as Error & { code?: string; lines?: number };
    throw new PermanentJobError('MALFORMED_CSV', `Malformed CSV${e.lines ? ` near line ${e.lines}` : ''}: ${e.message}`);
  }
  if (records.length === 0) throw new PermanentJobError('MALFORMED_CSV', 'CSV contains no records');

  const header = input.hasHeader ? records[0]! : records[0]!.map((_, i) => `column_${i + 1}`);
  const rows = input.hasHeader ? records.slice(1) : records;
  if (rows.length > LIMITS.csvMaxRows) throw new PermanentJobError('LIMIT_EXCEEDED', `CSV exceeds the limit of ${LIMITS.csvMaxRows} data rows`);
  if (header.length > LIMITS.csvMaxColumns) throw new PermanentJobError('LIMIT_EXCEEDED', `CSV exceeds the limit of ${LIMITS.csvMaxColumns} columns`);
  const seen = new Set<string>();
  for (const name of header) {
    if (!name) throw new PermanentJobError('MALFORMED_CSV', 'Header contains an empty column name');
    if (seen.has(name)) throw new PermanentJobError('MALFORMED_CSV', `Header contains duplicate column "${name}"`);
    seen.add(name);
  }
  ctx.progress(25, `Parsed ${rows.length} rows`);

  const columns = header.map((name, index) => {
    const values = rows.map((r) => r[index] ?? '');
    const present = values.filter((v) => v !== '');
    const types = new Map<InferredType, number>();
    for (const v of present) {
      const t = classify(v);
      types.set(t, (types.get(t) ?? 0) + 1);
    }
    let inferred: InferredType = 'empty';
    if (present.length > 0) {
      if (types.size === 1) inferred = [...types.keys()][0]!;
      else if ([...types.keys()].every((t) => t === 'integer' || t === 'number')) inferred = 'number';
      else inferred = 'string';
    }
    const numeric = inferred === 'integer' || inferred === 'number' ? numericStats(present.map(Number)) : null;
    const counts = new Map<string, number>();
    for (const v of present) counts.set(v, (counts.get(v) ?? 0) + 1);
    const topValues =
      inferred === 'string' || inferred === 'boolean'
        ? [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([value, count]) => ({ value: value.slice(0, 80), count }))
        : undefined;
    ctx.progress(25 + Math.round(((index + 1) / header.length) * 55), `Analysed column ${name}`);
    return {
      name,
      inferredType: inferred,
      missing: values.length - present.length,
      missingPercent: values.length ? Math.round(((values.length - present.length) / values.length) * 10_000) / 100 : 0,
      distinct: counts.size,
      ...(numeric ? { numeric } : {}),
      ...(topValues ? { topValues } : {}),
    };
  });

  ctx.progress(85, 'Validating schema');
  const violations: Array<{ column: string; row: number | null; message: string }> = [];
  let violationCount = 0;
  if (input.schema) {
    for (const spec of input.schema) {
      const index = header.indexOf(spec.name);
      if (index === -1) {
        violationCount += 1;
        violations.push({ column: spec.name, row: null, message: 'Column declared in schema is missing from the CSV' });
        continue;
      }
      rows.forEach((row, r) => {
        const value = row[index] ?? '';
        let message: string | null = null;
        if (value === '' && spec.required) message = 'Required value is missing';
        else if (value !== '' && !matchesType(value, spec.type)) message = `Expected ${spec.type}, got "${value.slice(0, 40)}"`;
        if (message) {
          violationCount += 1;
          if (violations.length < 50) violations.push({ column: spec.name, row: r + 1 + (input.hasHeader ? 1 : 0), message });
        }
      });
    }
  }

  const totalCells = rows.length * header.length;
  const missingCells = columns.reduce((acc, c) => acc + c.missing, 0);
  ctx.progress(95, 'Building report');
  return {
    summary: {
      kind: 'csv-report',
      rowCount: rows.length,
      columnCount: header.length,
      delimiter: input.delimiter,
      hasHeader: input.hasHeader,
      missingCells,
      missingPercent: totalCells ? Math.round((missingCells / totalCells) * 10_000) / 100 : 0,
      completeRows: rows.filter((r) => r.every((v) => v !== '')).length,
      columns,
      schemaValidation: input.schema
        ? { checked: true, valid: violationCount === 0, violationCount, violations, truncated: violationCount > violations.length }
        : { checked: false },
    },
  };
}
