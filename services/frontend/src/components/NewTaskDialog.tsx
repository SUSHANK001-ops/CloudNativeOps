import { useEffect, useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useNavigate } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { FileUp } from 'lucide-react';
import {
  BENCHMARK_ALGORITHMS,
  BENCHMARK_SIZE_LIMITS,
  LIMITS,
  TASK_TYPES,
  TASK_TYPE_LABELS,
  createTaskRequestSchema,
  type CreateTaskRequest,
  type TaskType,
} from '@taskflow/shared-types';
import { api, ApiError } from '@/lib/api';
import { newIdempotencyKey } from '@/lib/utils';
import { formatBytes } from '@/lib/format';
import { Dialog } from './ui/dialog';
import { Button } from './ui/button';
import { Field, Input, Textarea } from './ui/input';
import { Select } from './ui/select';

/**
 * Form model. Every field is a string or boolean so one form can serve all
 * task types; `toRequest` converts it to the typed API contract.
 */
const formSchema = z.object({
  type: z.enum(TASK_TYPES),
  name: z.string().max(LIMITS.taskNameMaxLength, `At most ${LIMITS.taskNameMaxLength} characters`),
  csv: z.string(),
  delimiter: z.enum([',', ';', '\t', '|']),
  hasHeader: z.boolean(),
  schemaSpec: z.string(),
  title: z.string(),
  description: z.string(),
  columns: z.string(),
  rows: z.string(),
  summary: z.string(),
  content: z.string(),
  contentType: z.enum(['text/plain', 'application/json']),
  level: z.string(),
  algorithm: z.enum(BENCHMARK_ALGORITHMS),
  size: z.string(),
  iterations: z.string(),
  failFirstAttempts: z.string(),
});
type FormValues = z.infer<typeof formSchema>;

const DEFAULTS: FormValues = {
  type: 'CSV_PROCESSING',
  name: '',
  csv: '',
  delimiter: ',',
  hasHeader: true,
  schemaSpec: '',
  title: '',
  description: '',
  columns: '',
  rows: '',
  summary: '',
  content: '',
  contentType: 'text/plain',
  level: '6',
  algorithm: 'prime-sieve',
  size: '2000000',
  iterations: '3',
  failFirstAttempts: '0',
};

const parseCell = (raw: string): string | number | null => {
  const v = raw.trim();
  if (v === '') return null;
  return /^[+-]?(\d+\.?\d*|\.\d+)$/.test(v) ? Number(v) : v;
};

function toRequest(v: FormValues): CreateTaskRequest {
  const name = v.name.trim() || undefined;
  switch (v.type) {
    case 'CSV_PROCESSING': {
      const schema = v.schemaSpec
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
        .map((line) => {
          const [col = '', type = 'string', req] = line.split(':').map((s) => s.trim());
          return { name: col, type: type as 'string', required: req === 'required' };
        });
      return { type: 'CSV_PROCESSING', name, input: { csv: v.csv, delimiter: v.delimiter, hasHeader: v.hasHeader, ...(schema.length ? { schema } : {}) } };
    }
    case 'PDF_REPORT':
      return {
        type: 'PDF_REPORT',
        name,
        input: {
          title: v.title,
          description: v.description,
          columns: v.columns.split(',').map((c) => c.trim()).filter(Boolean),
          rows: v.rows
            .split('\n')
            .filter((l) => l.trim() !== '')
            .map((l) => l.split(',').map(parseCell)),
          summary: v.summary
            .split('\n')
            .filter((l) => l.includes(':'))
            .map((l) => {
              const i = l.indexOf(':');
              return { label: l.slice(0, i).trim(), value: l.slice(i + 1).trim() };
            }),
        },
      };
    case 'DATA_COMPRESSION':
      return { type: 'DATA_COMPRESSION', name, input: { content: v.content, contentType: v.contentType, level: Number(v.level) } };
    case 'CPU_BENCHMARK':
      return {
        type: 'CPU_BENCHMARK',
        name,
        input: { algorithm: v.algorithm, size: Number(v.size), iterations: Number(v.iterations), failFirstAttempts: Number(v.failFirstAttempts) },
      };
  }
}

/** Maps contract paths (input.size) to form fields (size). */
const FIELD_FOR_PATH: Record<string, keyof FormValues> = {
  'input.csv': 'csv',
  'input.schema': 'schemaSpec',
  'input.title': 'title',
  'input.description': 'description',
  'input.columns': 'columns',
  'input.rows': 'rows',
  'input.summary': 'summary',
  'input.content': 'content',
  'input.level': 'level',
  'input.size': 'size',
  'input.iterations': 'iterations',
  'input.failFirstAttempts': 'failFirstAttempts',
  name: 'name',
};

function fieldFor(path: string): keyof FormValues | undefined {
  const exact = FIELD_FOR_PATH[path];
  if (exact) return exact;
  const prefix = Object.keys(FIELD_FOR_PATH).find((p) => path.startsWith(`${p}.`));
  return prefix ? FIELD_FOR_PATH[prefix] : undefined;
}

function FileLoader({ accept, maxBytes, onLoad }: { accept: string; maxBytes: number; onLoad: (text: string) => void }) {
  return (
    <label className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border border-border px-2.5 text-xs text-fg-2 hover:border-border-strong hover:text-fg">
      <FileUp className="size-3.5" /> Load file
      <input
        type="file"
        accept={accept}
        className="sr-only"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (!file) return;
          if (file.size > maxBytes) {
            toast.error(`File is ${formatBytes(file.size)}; the limit is ${formatBytes(maxBytes)}`);
            return;
          }
          onLoad(await file.text());
        }}
      />
    </label>
  );
}

export function NewTaskDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  // One key per dialog session: a double submit or network retry cannot create two tasks.
  const [idempotencyKey, setKey] = useState(newIdempotencyKey);
  const form = useForm<FormValues>({ resolver: zodResolver(formSchema), defaultValues: DEFAULTS });
  const { register, handleSubmit, watch, setValue, setError, reset, formState } = form;
  const type = watch('type');
  const algorithm = watch('algorithm');

  useEffect(() => {
    if (open) {
      reset(DEFAULTS);
      setKey(newIdempotencyKey());
    }
  }, [open, reset]);

  const mutation = useMutation({
    mutationFn: (body: CreateTaskRequest) => api.createTask(body, idempotencyKey),
    onSuccess: (task) => {
      void qc.invalidateQueries({ queryKey: ['tasks'] });
      void qc.invalidateQueries({ queryKey: ['stats'] });
      toast.success('Task submitted');
      onOpenChange(false);
      navigate(`/tasks/${task.id}`);
    },
    onError: (err) => {
      if (err instanceof ApiError && Array.isArray(err.details)) {
        for (const d of err.details as Array<{ path: string; message: string }>) {
          const field = fieldFor(d.path);
          if (field) setError(field, { message: d.message });
        }
      }
      toast.error(err instanceof ApiError ? err.message : 'Submission failed');
    },
  });

  const onSubmit = handleSubmit((values) => {
    const request = toRequest(values);
    const parsed = createTaskRequestSchema.safeParse(request);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const field = fieldFor(issue.path.join('.'));
        if (field) setError(field, { message: issue.message });
      }
      return;
    }
    mutation.mutate(request);
  });

  const limits = BENCHMARK_SIZE_LIMITS[algorithm];
  const err = (f: keyof FormValues) => formState.errors[f]?.message;
  const typeOptions = useMemo(() => TASK_TYPES.map((t) => ({ value: t, label: TASK_TYPE_LABELS[t] })), []);

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="New task"
      description="Input is validated here and again by the API and the worker."
      className="max-w-2xl"
      footer={
        <>
          <span className="mr-auto self-center font-mono text-2xs text-fg-3" title="Idempotency-Key sent with this submission">
            {idempotencyKey.slice(0, 15)}…
          </span>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void onSubmit()} disabled={mutation.isPending}>
            {mutation.isPending ? 'Submitting…' : 'Submit task'}
          </Button>
        </>
      }
    >
      <form className="flex flex-col gap-4" onSubmit={(e) => void onSubmit(e)} noValidate>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="type" label="Task type">
            <Select id="type" value={type} onChange={(v: TaskType) => setValue('type', v)} options={typeOptions} ariaLabel="Task type" />
          </Field>
          <Field id="name" label="Name (optional)" error={err('name')}>
            <Input id="name" placeholder="e.g. orders-2024-q3" aria-invalid={Boolean(err('name'))} {...register('name')} />
          </Field>
        </div>

        {type === 'CSV_PROCESSING' ? (
          <>
            <Field id="csv" label="CSV data" error={err('csv')} hint={`Up to ${formatBytes(LIMITS.csvMaxBytes)} and ${LIMITS.csvMaxRows.toLocaleString()} rows.`}>
              <Textarea id="csv" rows={8} spellCheck={false} placeholder={'id,region,amount\n1,emea,120.5'} aria-invalid={Boolean(err('csv'))} {...register('csv')} />
            </Field>
            <div className="flex flex-wrap items-center gap-3">
              <FileLoader accept=".csv,text/csv,text/plain" maxBytes={LIMITS.csvMaxBytes} onLoad={(t) => setValue('csv', t, { shouldValidate: true })} />
              <Select
                value={watch('delimiter')}
                onChange={(v) => setValue('delimiter', v)}
                ariaLabel="Delimiter"
                options={[
                  { value: ',', label: 'Comma' },
                  { value: ';', label: 'Semicolon' },
                  { value: '\t', label: 'Tab' },
                  { value: '|', label: 'Pipe' },
                ]}
              />
              <label className="inline-flex items-center gap-2 text-sm text-fg-2">
                <input type="checkbox" className="accent-[var(--accent)]" {...register('hasHeader')} /> First row is a header
              </label>
            </div>
            <Field id="schemaSpec" label="Schema (optional)" error={err('schemaSpec')} hint="One column per line: name:type[:required]. Types: string, number, integer, boolean, date.">
              <Textarea id="schemaSpec" rows={3} spellCheck={false} placeholder={'id:integer:required\namount:number'} {...register('schemaSpec')} />
            </Field>
          </>
        ) : null}

        {type === 'PDF_REPORT' ? (
          <>
            <Field id="title" label="Report title" error={err('title')}>
              <Input id="title" aria-invalid={Boolean(err('title'))} {...register('title')} />
            </Field>
            <Field id="description" label="Description" error={err('description')}>
              <Textarea id="description" rows={2} className="font-sans text-sm" {...register('description')} />
            </Field>
            <Field id="columns" label="Columns" error={err('columns')} hint={`Comma-separated, up to ${LIMITS.pdfMaxColumns}.`}>
              <Input id="columns" placeholder="Region, Jobs, Success rate" aria-invalid={Boolean(err('columns'))} {...register('columns')} />
            </Field>
            <Field id="rows" label="Rows" error={err('rows')} hint={`One row per line, comma-separated. Numbers are right-aligned. Up to ${LIMITS.pdfMaxRows} rows.`}>
              <Textarea id="rows" rows={6} spellCheck={false} aria-invalid={Boolean(err('rows'))} {...register('rows')} />
            </Field>
            <Field id="summary" label="Summary (optional)" error={err('summary')} hint="One item per line as label: value.">
              <Textarea id="summary" rows={3} spellCheck={false} {...register('summary')} />
            </Field>
          </>
        ) : null}

        {type === 'DATA_COMPRESSION' ? (
          <>
            <Field id="content" label="Content" error={err('content')} hint={`Up to ${formatBytes(LIMITS.compressionMaxBytes)}.`}>
              <Textarea id="content" rows={8} spellCheck={false} aria-invalid={Boolean(err('content'))} {...register('content')} />
            </Field>
            <div className="flex flex-wrap items-end gap-3">
              <FileLoader accept="text/*,.json,.txt,.log,.csv" maxBytes={LIMITS.compressionMaxBytes} onLoad={(t) => setValue('content', t, { shouldValidate: true })} />
              <Select
                value={watch('contentType')}
                onChange={(v) => setValue('contentType', v)}
                ariaLabel="Content type"
                options={[
                  { value: 'text/plain', label: 'Plain text' },
                  { value: 'application/json', label: 'JSON' },
                ]}
              />
              <div className="w-28">
                <Field id="level" label="gzip level" error={err('level')}>
                  <Input id="level" type="number" min={1} max={9} {...register('level')} />
                </Field>
              </div>
            </div>
          </>
        ) : null}

        {type === 'CPU_BENCHMARK' ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="algorithm" label="Algorithm">
              <Select
                id="algorithm"
                value={algorithm}
                onChange={(v) => setValue('algorithm', v)}
                options={BENCHMARK_ALGORITHMS.map((a) => ({ value: a, label: a }))}
              />
            </Field>
            <Field id="size" label={`Size (${limits.unit})`} error={err('size')} hint={`${limits.min.toLocaleString()} – ${limits.max.toLocaleString()}`}>
              <Input id="size" type="number" inputMode="numeric" aria-invalid={Boolean(err('size'))} {...register('size')} />
            </Field>
            <Field id="iterations" label="Iterations" error={err('iterations')} hint="1 – 10">
              <Input id="iterations" type="number" min={1} max={10} {...register('iterations')} />
            </Field>
            <Field id="failFirstAttempts" label="Fault injection" error={err('failFirstAttempts')} hint="Fail the first N attempts with a transient error to exercise retries. 0 disables.">
              <Input id="failFirstAttempts" type="number" min={0} max={5} {...register('failFirstAttempts')} />
            </Field>
          </div>
        ) : null}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
