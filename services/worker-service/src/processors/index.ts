import type { TaskType } from '@taskflow/shared-types';
import { processBenchmark } from './benchmark';
import { processCompression } from './compression';
import { processCsv } from './csv';
import { processPdf } from './pdf';
import type { ProcessorContext, ProcessorOutput } from './types';

export type Processor = (input: unknown, ctx: ProcessorContext) => Promise<ProcessorOutput>;

export const PROCESSORS: Record<TaskType, Processor> = {
  CSV_PROCESSING: processCsv,
  PDF_REPORT: processPdf,
  DATA_COMPRESSION: processCompression,
  CPU_BENCHMARK: (input, ctx) => processBenchmark(input, ctx),
};

export type { ProcessorContext, ProcessorOutput };
