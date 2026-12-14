import { z } from 'zod';

export const TASK_STATUSES = ['PENDING', 'PROCESSING', 'COMPLETED', 'FAILED', 'CANCELLED'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const TASK_TYPES = ['CSV_PROCESSING', 'PDF_REPORT', 'DATA_COMPRESSION', 'CPU_BENCHMARK'] as const;
export type TaskType = (typeof TASK_TYPES)[number];

export const ATTEMPT_STATUSES = ['RUNNING', 'SUCCEEDED', 'FAILED', 'ABANDONED'] as const;
export type AttemptStatus = (typeof ATTEMPT_STATUSES)[number];

export const TASK_EVENT_TYPES = [
  'CREATED',
  'ENQUEUED',
  'STARTED',
  'ATTEMPT_ABANDONED',
  'RETRY_SCHEDULED',
  'COMPLETED',
  'FAILED',
  'CANCELLED',
  'RETRY_REQUESTED',
  'REQUEUED',
  'WORKER_LOST',
] as const;
export type TaskEventType = (typeof TASK_EVENT_TYPES)[number];

/** Queues are split by workload profile so CPU-heavy jobs cannot starve light jobs. */
export const QUEUE_NAMES = ['standard', 'compute'] as const;
export type QueueName = (typeof QUEUE_NAMES)[number];

export const TASK_QUEUE: Record<TaskType, QueueName> = {
  CSV_PROCESSING: 'standard',
  DATA_COMPRESSION: 'standard',
  PDF_REPORT: 'compute',
  CPU_BENCHMARK: 'compute',
};

export const TASK_TYPE_LABELS: Record<TaskType, string> = {
  CSV_PROCESSING: 'CSV processing',
  PDF_REPORT: 'PDF report',
  DATA_COMPRESSION: 'Data compression',
  CPU_BENCHMARK: 'CPU benchmark',
};

// ---------------------------------------------------------------------------
// Input limits. These are enforced at the API boundary and again in the worker.
// ---------------------------------------------------------------------------
export const LIMITS = {
  csvMaxBytes: 1_000_000,
  csvMaxRows: 50_000,
  csvMaxColumns: 100,
  pdfMaxRows: 1_000,
  pdfMaxColumns: 12,
  pdfMaxCellLength: 200,
  compressionMaxBytes: 2_000_000,
  benchmarkMaxDurationMs: 60_000,
  taskNameMaxLength: 120,
  idempotencyKeyMaxLength: 128,
} as const;

const utf8Length = (value: string): number => new TextEncoder().encode(value).length;

export const csvColumnSchema = z.object({
  name: z.string().min(1).max(128),
  type: z.enum(['string', 'number', 'integer', 'boolean', 'date']),
  required: z.boolean().default(false),
});
export type CsvColumnSpec = z.infer<typeof csvColumnSchema>;

export const csvProcessingInputSchema = z.object({
  csv: z
    .string()
    .min(1, 'CSV content is required')
    .refine((v) => utf8Length(v) <= LIMITS.csvMaxBytes, {
      message: `CSV content must not exceed ${LIMITS.csvMaxBytes} bytes`,
    }),
  delimiter: z.enum([',', ';', '\t', '|']).default(','),
  hasHeader: z.boolean().default(true),
  schema: z.array(csvColumnSchema).max(LIMITS.csvMaxColumns).optional(),
});

const pdfCell = z.union([z.string().max(LIMITS.pdfMaxCellLength), z.number().finite(), z.null()]);

export const pdfReportInputSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    description: z.string().max(5000).default(''),
    columns: z.array(z.string().trim().min(1).max(60)).min(1).max(LIMITS.pdfMaxColumns),
    rows: z.array(z.array(pdfCell)).max(LIMITS.pdfMaxRows),
    summary: z
      .array(z.object({ label: z.string().trim().min(1).max(80), value: z.string().max(200) }))
      .max(20)
      .default([]),
  })
  .superRefine((value, ctx) => {
    value.rows.forEach((row, index) => {
      if (row.length !== value.columns.length) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['rows', index],
          message: `Row ${index + 1} has ${row.length} cells but ${value.columns.length} columns are defined`,
        });
      }
    });
  });

export const dataCompressionInputSchema = z.object({
  content: z
    .string()
    .min(1)
    .refine((v) => utf8Length(v) <= LIMITS.compressionMaxBytes, {
      message: `Content must not exceed ${LIMITS.compressionMaxBytes} bytes`,
    }),
  contentType: z.enum(['text/plain', 'application/json']).default('text/plain'),
  level: z.number().int().min(1).max(9).default(6),
});

export const BENCHMARK_ALGORITHMS = ['prime-sieve', 'sha256-chain', 'matrix-multiply'] as const;
export type BenchmarkAlgorithm = (typeof BENCHMARK_ALGORITHMS)[number];

/** Upper bounds keep every benchmark well under the execution limit on a single core. */
export const BENCHMARK_SIZE_LIMITS: Record<BenchmarkAlgorithm, { min: number; max: number; unit: string }> = {
  'prime-sieve': { min: 1_000, max: 20_000_000, unit: 'upper bound' },
  'sha256-chain': { min: 1_000, max: 5_000_000, unit: 'hash rounds' },
  'matrix-multiply': { min: 8, max: 400, unit: 'matrix dimension' },
};

export const cpuBenchmarkInputSchema = z
  .object({
    algorithm: z.enum(BENCHMARK_ALGORITHMS),
    size: z.number().int().positive(),
    iterations: z.number().int().min(1).max(10).default(1),
    /**
     * Fault injection for resilience testing: the first N attempts fail with a
     * transient error. Disabled unless the task service runs with
     * ALLOW_FAULT_INJECTION=true.
     */
    failFirstAttempts: z.number().int().min(0).max(5).default(0),
  })
  .superRefine((value, ctx) => {
    const limits = BENCHMARK_SIZE_LIMITS[value.algorithm];
    if (value.size < limits.min || value.size > limits.max) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['size'],
        message: `size for ${value.algorithm} must be between ${limits.min} and ${limits.max}`,
      });
    }
  });

export type CsvProcessingInput = z.infer<typeof csvProcessingInputSchema>;
export type PdfReportInput = z.infer<typeof pdfReportInputSchema>;
export type DataCompressionInput = z.infer<typeof dataCompressionInputSchema>;
export type CpuBenchmarkInput = z.infer<typeof cpuBenchmarkInputSchema>;

export const TASK_INPUT_SCHEMAS = {
  CSV_PROCESSING: csvProcessingInputSchema,
  PDF_REPORT: pdfReportInputSchema,
  DATA_COMPRESSION: dataCompressionInputSchema,
  CPU_BENCHMARK: cpuBenchmarkInputSchema,
} as const;

export interface TaskInputByType {
  CSV_PROCESSING: CsvProcessingInput;
  PDF_REPORT: PdfReportInput;
  DATA_COMPRESSION: DataCompressionInput;
  CPU_BENCHMARK: CpuBenchmarkInput;
}

export const createTaskRequestSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('CSV_PROCESSING'),
    name: z.string().trim().max(LIMITS.taskNameMaxLength).optional(),
    input: csvProcessingInputSchema,
  }),
  z.object({
    type: z.literal('PDF_REPORT'),
    name: z.string().trim().max(LIMITS.taskNameMaxLength).optional(),
    input: pdfReportInputSchema,
  }),
  z.object({
    type: z.literal('DATA_COMPRESSION'),
    name: z.string().trim().max(LIMITS.taskNameMaxLength).optional(),
    input: dataCompressionInputSchema,
  }),
  z.object({
    type: z.literal('CPU_BENCHMARK'),
    name: z.string().trim().max(LIMITS.taskNameMaxLength).optional(),
    input: cpuBenchmarkInputSchema,
  }),
]);
export type CreateTaskRequest = z.input<typeof createTaskRequestSchema>;
export type ParsedCreateTaskRequest = z.output<typeof createTaskRequestSchema>;

export const TASK_SORT_FIELDS = ['createdAt', 'startedAt', 'durationMs', 'attemptCount', 'status', 'type'] as const;

export const listTasksQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  status: z
    .union([z.enum(TASK_STATUSES), z.string().transform((v) => v.split(','))])
    .optional()
    .transform((v) => (v === undefined ? undefined : Array.isArray(v) ? v : [v]))
    .pipe(z.array(z.enum(TASK_STATUSES)).optional()),
  type: z.enum(TASK_TYPES).optional(),
  queue: z.enum(QUEUE_NAMES).optional(),
  q: z.string().trim().max(120).optional(),
  sortBy: z.enum(TASK_SORT_FIELDS).default('createdAt'),
  sortOrder: z.enum(['asc', 'desc']).default('desc'),
  scope: z.enum(['mine', 'all']).default('mine'),
});
export type ListTasksQuery = z.infer<typeof listTasksQuerySchema>;
