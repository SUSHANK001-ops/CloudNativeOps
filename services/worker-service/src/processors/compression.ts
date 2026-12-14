import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';
import { dataCompressionInputSchema } from '@taskflow/shared-types';
import { PermanentJobError } from '../errors';
import type { ProcessorContext, ProcessorOutput } from './types';

const gzipAsync = promisify(gzip);
const gunzipAsync = promisify(gunzip);

export async function processCompression(rawInput: unknown, ctx: ProcessorContext): Promise<ProcessorOutput> {
  const parsed = dataCompressionInputSchema.safeParse(rawInput);
  if (!parsed.success) throw new PermanentJobError('INVALID_INPUT', parsed.error.issues.map((i) => i.message).join('; '));
  const input = parsed.data;

  if (input.contentType === 'application/json') {
    try {
      JSON.parse(input.content);
    } catch (err) {
      throw new PermanentJobError('INVALID_JSON', `Content is declared as JSON but does not parse: ${(err as Error).message}`);
    }
  }

  const original = Buffer.from(input.content, 'utf8');
  ctx.progress(20, 'Compressing');
  const started = performance.now();
  const compressed = await gzipAsync(original, { level: input.level });
  const compressionMs = performance.now() - started;

  ctx.progress(70, 'Verifying round trip');
  const restored = await gunzipAsync(compressed);
  const originalSha256 = createHash('sha256').update(original).digest('hex');
  if (createHash('sha256').update(restored).digest('hex') !== originalSha256) {
    throw new PermanentJobError('INTEGRITY_CHECK_FAILED', 'Decompressed output does not match the input');
  }

  const extension = input.contentType === 'application/json' ? 'json' : 'txt';
  return {
    summary: {
      kind: 'compression-report',
      algorithm: 'gzip',
      level: input.level,
      contentType: input.contentType,
      originalBytes: original.length,
      compressedBytes: compressed.length,
      compressionRatio: Math.round((compressed.length / original.length) * 10_000) / 10_000,
      spaceSavingsPercent: Math.round((1 - compressed.length / original.length) * 10_000) / 100,
      compressionMs: Math.round(compressionMs * 100) / 100,
      originalSha256,
      roundTripVerified: true,
    },
    artifact: { base64: compressed.toString('base64'), contentType: 'application/gzip', fileName: `compressed-data.${extension}.gz` },
  };
}
