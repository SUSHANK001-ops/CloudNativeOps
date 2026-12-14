import PDFDocument from 'pdfkit';
import { pdfReportInputSchema, type PdfReportInput } from '@taskflow/shared-types';
import { PermanentJobError } from '../errors';
import type { ProcessorContext, ProcessorOutput } from './types';

const PAGE = { margin: 48, rowHeight: 16, headerHeight: 18 };
const INK = '#1F2328';
const MUTED = '#59636E';
const RULE = '#D0D7DE';
const STRIPE = '#F6F8FA';

/** Built-in PDF fonts use WinAnsi; replace characters outside it rather than emit broken glyphs. */
const toWinAnsi = (value: string) => value.replace(/[^\x20-\x7E\xA0-\xFF\n]/g, '?');

function fit(doc: PDFKit.PDFDocument, text: string, width: number): string {
  if (doc.widthOfString(text) <= width) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (doc.widthOfString(`${text.slice(0, mid)}...`) <= width) lo = mid;
    else hi = mid - 1;
  }
  return `${text.slice(0, lo)}...`;
}

function formatCell(value: string | number | null): string {
  if (value === null) return '';
  if (typeof value === 'number') return Number.isInteger(value) ? value.toLocaleString('en-US') : value.toLocaleString('en-US', { maximumFractionDigits: 4 });
  return toWinAnsi(value);
}

export function renderPdf(input: PdfReportInput, generatedAt: Date, onRow?: (index: number) => void): Promise<{ buffer: Buffer; pages: number }> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margins: { top: PAGE.margin, bottom: PAGE.margin, left: PAGE.margin, right: PAGE.margin },
      bufferPages: true,
      info: { Title: toWinAnsi(input.title), Producer: 'TaskFlow worker-service', Creator: 'TaskFlow', CreationDate: generatedAt },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('error', reject);

    const left = PAGE.margin;
    const width = doc.page.width - PAGE.margin * 2;
    const bottom = doc.page.height - PAGE.margin - 20;

    doc.fillColor(INK).font('Helvetica-Bold').fontSize(18).text(toWinAnsi(input.title), left, PAGE.margin, { width });
    doc.moveDown(0.3);
    doc.font('Helvetica').fontSize(9).fillColor(MUTED).text(`Generated ${generatedAt.toISOString().replace('T', ' ').slice(0, 19)} UTC`, { width });
    if (input.description) {
      doc.moveDown(0.8);
      doc.fontSize(10).fillColor(INK).text(toWinAnsi(input.description), { width, lineGap: 2 });
    }

    if (input.summary.length > 0) {
      doc.moveDown(1);
      doc.font('Helvetica-Bold').fontSize(11).fillColor(INK).text('Summary');
      doc.moveDown(0.3);
      for (const item of input.summary) {
        const y = doc.y;
        doc.font('Helvetica').fontSize(9.5).fillColor(MUTED).text(toWinAnsi(item.label), left, y, { width: 180 });
        doc.fillColor(INK).text(toWinAnsi(item.value), left + 190, y, { width: width - 190 });
        doc.moveDown(0.2);
      }
    }

    doc.moveDown(1);
    doc.font('Helvetica-Bold').fontSize(11).fillColor(INK).text(`Data (${input.rows.length} rows)`, left);
    doc.moveDown(0.4);

    const colWidth = width / input.columns.length;
    const cellPad = 4;
    const numericCols = input.columns.map((_, i) => input.rows.length > 0 && input.rows.every((r) => r[i] === null || typeof r[i] === 'number'));

    const drawHeader = (y: number) => {
      doc.rect(left, y, width, PAGE.headerHeight).fill('#EAEEF2');
      doc.font('Helvetica-Bold').fontSize(8).fillColor(INK);
      input.columns.forEach((col, i) => {
        doc.text(fit(doc, toWinAnsi(col), colWidth - cellPad * 2), left + i * colWidth + cellPad, y + 5, {
          width: colWidth - cellPad * 2,
          align: numericCols[i] ? 'right' : 'left',
          lineBreak: false,
        });
      });
      return y + PAGE.headerHeight;
    };

    let y = drawHeader(doc.y);
    doc.font('Helvetica').fontSize(8);
    input.rows.forEach((row, r) => {
      if (y + PAGE.rowHeight > bottom) {
        doc.addPage();
        y = drawHeader(PAGE.margin);
        doc.font('Helvetica').fontSize(8);
      }
      if (r % 2 === 1) doc.rect(left, y, width, PAGE.rowHeight).fill(STRIPE);
      doc.fillColor(INK);
      row.forEach((cell, i) => {
        doc.text(fit(doc, formatCell(cell), colWidth - cellPad * 2), left + i * colWidth + cellPad, y + 4, {
          width: colWidth - cellPad * 2,
          align: numericCols[i] ? 'right' : 'left',
          lineBreak: false,
        });
      });
      y += PAGE.rowHeight;
      doc.moveTo(left, y).lineTo(left + width, y).lineWidth(0.5).strokeColor(RULE).stroke();
      onRow?.(r);
    });
    if (input.rows.length === 0) {
      doc.font('Helvetica').fontSize(9).fillColor(MUTED).text('No rows were supplied.', left, y + 6);
    }

    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i += 1) {
      doc.switchToPage(i);
      doc.font('Helvetica').fontSize(8).fillColor(MUTED);
      doc.text(`${toWinAnsi(input.title).slice(0, 80)}  |  Page ${i + 1} of ${range.count}`, left, doc.page.height - PAGE.margin + 10, {
        width,
        align: 'right',
        lineBreak: false,
      });
    }
    const pages = range.count;
    doc.on('end', () => resolve({ buffer: Buffer.concat(chunks), pages }));
    doc.end();
  });
}

export async function processPdf(rawInput: unknown, ctx: ProcessorContext): Promise<ProcessorOutput> {
  const parsed = pdfReportInputSchema.safeParse(rawInput);
  if (!parsed.success) throw new PermanentJobError('INVALID_INPUT', parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  const input = parsed.data;
  const generatedAt = new Date();

  ctx.progress(10, 'Rendering PDF');
  const total = Math.max(1, input.rows.length);
  const { buffer, pages } = await renderPdf(input, generatedAt, (i) => {
    if (i % 50 === 0) ctx.progress(10 + Math.round((i / total) * 80), `Rendered ${i + 1} of ${input.rows.length} rows`);
  });
  if (buffer.subarray(0, 5).toString('latin1') !== '%PDF-') throw new PermanentJobError('RENDER_FAILED', 'Renderer did not produce a PDF');

  const slug = input.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'report';
  return {
    summary: {
      kind: 'pdf-report',
      title: input.title,
      pages,
      rowCount: input.rows.length,
      columnCount: input.columns.length,
      summaryItems: input.summary.length,
      sizeBytes: buffer.length,
      generatedAt: generatedAt.toISOString(),
    },
    artifact: { base64: buffer.toString('base64'), contentType: 'application/pdf', fileName: `${slug}.pdf` },
  };
}
