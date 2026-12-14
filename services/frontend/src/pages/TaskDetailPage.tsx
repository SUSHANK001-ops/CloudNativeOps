import { useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import { ArrowLeft, Download, RotateCcw, XCircle } from 'lucide-react';
import { canCancel, canRetry, isSettled, type TaskDetailDto, type TaskResultDto } from '@taskflow/shared-types';
import { toast } from 'sonner';
import { PageHeader, SectionHeading } from '@/components/PageHeader';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Button } from '@/components/ui/button';
import { TaskStatusIndicator, StatusIndicator } from '@/components/StatusIndicator';
import { CopyButton } from '@/components/CopyButton';
import { JSONViewer } from '@/components/JSONViewer';
import { ActivityTimeline } from '@/components/ActivityTimeline';
import { LogViewer } from '@/components/LogViewer';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { EmptyState, ErrorState, LoadingSkeleton } from '@/components/States';
import { api, ApiError } from '@/lib/api';
import { useAttempts, useEvents, useResult, useTask, useTaskAction } from '@/lib/queries';
import { formatBytes, formatDateTime, formatDuration, formatNumber, formatRelative, typeLabel } from '@/lib/format';
import { cn } from '@/lib/utils';

function Property({ label, children, mono }: { label: string; children: ReactNode; mono?: boolean }) {
  return (
    <div className="grid grid-cols-[140px_minmax(0,1fr)] gap-4 border-b border-border/70 py-2 text-sm last:border-b-0">
      <dt className="text-fg-2">{label}</dt>
      <dd className={cn('min-w-0 break-words text-fg', mono && 'font-mono text-xs leading-5')}>{children}</dd>
    </div>
  );
}

function ProgressBar({ task }: { task: TaskDetailDto }) {
  const tone = task.status === 'FAILED' ? 'bg-error' : task.status === 'COMPLETED' ? 'bg-success' : task.status === 'CANCELLED' ? 'bg-fg-3' : 'bg-accent';
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between text-xs">
        <span className="text-fg-2">{task.progressMessage ?? (task.status === 'PENDING' ? 'Waiting for a worker' : '—')}</span>
        <span className="tnum font-mono text-fg">{task.progress}%</span>
      </div>
      <div className="h-1 overflow-hidden rounded-full bg-elevated" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={task.progress}>
        <div className={cn('h-full rounded-full transition-[width] duration-300', tone)} style={{ width: `${task.progress}%` }} />
      </div>
    </div>
  );
}

/** Readable rendering of each result kind; the raw JSON is always available below. */
function ResultPreview({ result }: { result: TaskResultDto }) {
  const s = result.summary as Record<string, unknown>;
  const kind = s.kind as string | undefined;
  if (kind === 'csv-report') {
    const columns = (s.columns as Array<Record<string, unknown>>) ?? [];
    const validation = s.schemaValidation as { checked: boolean; valid?: boolean; violationCount?: number; violations?: Array<{ column: string; row: number | null; message: string }> };
    return (
      <div className="flex flex-col gap-6">
        <dl className="grid grid-cols-2 gap-x-8 sm:grid-cols-4">
          {[
            ['Rows', formatNumber(s.rowCount as number)],
            ['Columns', formatNumber(s.columnCount as number)],
            ['Missing cells', `${formatNumber(s.missingCells as number)} (${s.missingPercent}%)`],
            ['Complete rows', formatNumber(s.completeRows as number)],
          ].map(([k, v]) => (
            <div key={k} className="py-1">
              <dt className="text-xs text-fg-2">{k}</dt>
              <dd className="tnum text-lg font-semibold text-fg">{v}</dd>
            </div>
          ))}
        </dl>
        {validation.checked ? (
          <div>
            <StatusIndicator tone={validation.valid ? 'success' : 'error'} label={validation.valid ? 'Schema valid' : `${validation.violationCount} schema violations`} />
            {validation.violations?.length ? (
              <ul className="mt-2 flex flex-col gap-1 font-mono text-xs text-fg-2">
                {validation.violations.slice(0, 10).map((v, i) => (
                  <li key={i}>
                    {v.column}
                    {v.row ? ` · line ${v.row}` : ''} — {v.message}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border text-left text-xs text-fg-2">
                {['Column', 'Type', 'Missing', 'Distinct', 'Min', 'Max', 'Mean', 'Median'].map((h, i) => (
                  <th key={h} className={cn('h-8 px-3 font-medium first:pl-0', i >= 2 && 'text-right')}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {columns.map((c) => {
                const n = c.numeric as Record<string, number> | undefined;
                return (
                  <tr key={c.name as string} className="h-9 border-b border-border/70">
                    <td className="pr-3 font-mono text-xs text-fg">{c.name as string}</td>
                    <td className="px-3 text-fg-2">{c.inferredType as string}</td>
                    <td className="tnum px-3 text-right text-fg-2">{formatNumber(c.missing as number)}</td>
                    <td className="tnum px-3 text-right text-fg-2">{formatNumber(c.distinct as number)}</td>
                    <td className="tnum px-3 text-right text-fg-2">{n ? n.min : '—'}</td>
                    <td className="tnum px-3 text-right text-fg-2">{n ? n.max : '—'}</td>
                    <td className="tnum px-3 text-right text-fg-2">{n ? n.mean : '—'}</td>
                    <td className="tnum pl-3 text-right text-fg-2">{n ? n.median : '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    );
  }
  const facts: Array<[string, string]> =
    kind === 'compression-report'
      ? [
          ['Original size', formatBytes(s.originalBytes as number)],
          ['Compressed size', formatBytes(s.compressedBytes as number)],
          ['Ratio', String(s.compressionRatio)],
          ['Space saved', `${s.spaceSavingsPercent}%`],
          ['Compression time', formatDuration(s.compressionMs as number)],
          ['gzip level', String(s.level)],
        ]
      : kind === 'pdf-report'
        ? [
            ['Pages', formatNumber(s.pages as number)],
            ['Rows', formatNumber(s.rowCount as number)],
            ['Columns', formatNumber(s.columnCount as number)],
            ['File size', formatBytes(s.sizeBytes as number)],
          ]
        : kind === 'benchmark-report'
          ? [
              ['Algorithm', String(s.algorithm)],
              ['Size', formatNumber(s.size as number)],
              ['Mean iteration', formatDuration(s.meanMs as number)],
              ['Fastest / slowest', `${formatDuration(s.minMs as number)} / ${formatDuration(s.maxMs as number)}`],
              ['Total', formatDuration(s.totalMs as number)],
              ['Checksum', String(s.checksum).slice(0, 24)],
            ]
          : [];
  if (facts.length === 0) return null;
  return (
    <dl className="grid grid-cols-2 gap-x-8 sm:grid-cols-3">
      {facts.map(([k, v]) => (
        <div key={k} className="py-1.5">
          <dt className="text-xs text-fg-2">{k}</dt>
          <dd className="tnum text-md font-semibold text-fg">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export function TaskDetailPage() {
  const { id = '' } = useParams();
  const task = useTask(id);
  const live = Boolean(task.data && !isSettled(task.data.status));
  const attempts = useAttempts(id, live);
  const events = useEvents(id, live);
  const result = useResult(id, Boolean(task.data?.hasResult));
  const cancel = useTaskAction('cancel');
  const retry = useTaskAction('retry');
  const [confirm, setConfirm] = useState<'cancel' | 'retry' | null>(null);
  const [downloading, setDownloading] = useState(false);

  if (task.error) {
    return (
      <>
        <BackLink />
        <ErrorState error={task.error} onRetry={(task.error as ApiError).status === 404 ? undefined : () => void task.refetch()} />
      </>
    );
  }
  if (!task.data) return <LoadingSkeleton rows={8} />;
  const t = task.data;

  const download = async () => {
    setDownloading(true);
    try {
      await api.download(t.id);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setDownloading(false);
    }
  };

  return (
    <>
      <BackLink />
      <PageHeader
        title={t.name ?? typeLabel(t.type)}
        meta={
          <>
            <TaskStatusIndicator status={t.status} />
            <span className="inline-flex items-center gap-1 font-mono">
              {t.id}
              <CopyButton value={t.id} label="Copy task ID" />
            </span>
            <span>{typeLabel(t.type)}</span>
            <span className="font-mono">queue: {t.queue}</span>
          </>
        }
        actions={
          <>
            {canRetry(t.status) ? (
              <Button onClick={() => setConfirm('retry')}>
                <RotateCcw /> Retry
              </Button>
            ) : null}
            {canCancel(t.status) ? (
              <Button variant="danger" onClick={() => setConfirm('cancel')}>
                <XCircle /> Cancel
              </Button>
            ) : null}
            {t.hasResult ? (
              <Button variant="primary" onClick={() => void download()} disabled={downloading}>
                <Download /> {downloading ? 'Downloading…' : 'Download result'}
              </Button>
            ) : null}
          </>
        }
      />

      <div className="mb-6 max-w-xl">
        <ProgressBar task={t} />
      </div>

      {t.status === 'FAILED' || (t.errorMessage && t.status === 'PENDING') ? (
        <div role="alert" className={cn('mb-6 rounded-md border px-4 py-3', t.status === 'FAILED' ? 'border-error/40 bg-error-soft' : 'border-warning/40 bg-warning-soft')}>
          <p className={cn('text-sm font-medium', t.status === 'FAILED' ? 'text-error' : 'text-warning')}>
            {t.status === 'FAILED' ? 'Task failed' : 'Last attempt failed; retry scheduled'}
            {t.errorCode ? <span className="ml-2 font-mono text-xs">{t.errorCode}</span> : null}
          </p>
          <p className="mt-1 break-words font-mono text-xs text-fg">{t.errorMessage}</p>
        </div>
      ) : null}

      <Tabs defaultValue="overview">
        <TabsList>
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="execution">Execution{attempts.data ? <span className="tnum text-2xs text-fg-3">{attempts.data.data.length}</span> : null}</TabsTrigger>
          <TabsTrigger value="events">Events</TabsTrigger>
          <TabsTrigger value="result" disabled={!t.hasResult} className="disabled:opacity-40">
            Result
          </TabsTrigger>
        </TabsList>

        <TabsContent value="overview">
          <div className="grid gap-x-10 gap-y-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
            <section>
              <SectionHeading title="Details" />
              <dl>
                <Property label="Status">
                  <TaskStatusIndicator status={t.status} />
                </Property>
                <Property label="Type">{typeLabel(t.type)}</Property>
                <Property label="Created">{formatDateTime(t.createdAt)}</Property>
                <Property label="Started">{formatDateTime(t.startedAt)}</Property>
                <Property label="Completed">{formatDateTime(t.completedAt)}</Property>
                <Property label="Duration">{formatDuration(t.durationMs)}</Property>
                <Property label="Attempts">
                  {t.attemptCount} of {t.maxAttempts} per run
                </Property>
                <Property label="Worker" mono>
                  {t.workerId ?? '—'}
                </Property>
                <Property label="Last heartbeat">{formatRelative(t.lastHeartbeatAt)}</Property>
                <Property label="Input size">{formatBytes(t.inputSizeBytes)}</Property>
                <Property label="Idempotency key" mono>
                  {t.idempotencyKey ?? '—'}
                </Property>
              </dl>
            </section>
            <section className="min-w-0">
              <SectionHeading title="Input parameters" />
              <JSONViewer value={t.input} />
            </section>
          </div>
        </TabsContent>

        <TabsContent value="execution">
          {!attempts.data ? (
            <LoadingSkeleton rows={3} />
          ) : attempts.data.data.length === 0 ? (
            <EmptyState title="No attempts yet" description="The task is waiting in the queue for a worker." />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border text-left text-xs text-fg-2">
                    {['#', 'Status', 'Worker', 'Queued wait', 'Started', 'Finished', 'Duration', 'Error'].map((h, i) => (
                      <th key={h} className={cn('h-8 px-3 font-medium first:pl-0', (i === 3 || i === 6) && 'text-right')}>
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {attempts.data.data.map((a) => (
                    <tr key={a.id} className="h-10 border-b border-border/70 align-middle">
                      <td className="tnum pr-3 font-mono text-xs">{a.attemptNumber}</td>
                      <td className="px-3">
                        <StatusIndicator
                          tone={a.status === 'SUCCEEDED' ? 'success' : a.status === 'FAILED' ? 'error' : a.status === 'ABANDONED' ? 'warning' : 'accent'}
                          label={a.status.toLowerCase()}
                          pulse={a.status === 'RUNNING'}
                          className="capitalize"
                        />
                      </td>
                      <td className="max-w-[200px] truncate px-3 font-mono text-xs text-fg-2" title={a.workerId}>
                        {a.workerId}
                      </td>
                      <td className="tnum px-3 text-right text-fg-2">{a.queuedAt ? formatDuration(Math.max(0, Date.parse(a.startedAt) - Date.parse(a.queuedAt))) : '—'}</td>
                      <td className="tnum whitespace-nowrap px-3 text-fg-2">{formatDateTime(a.startedAt)}</td>
                      <td className="tnum whitespace-nowrap px-3 text-fg-2">{formatDateTime(a.finishedAt)}</td>
                      <td className="tnum px-3 text-right text-fg-2">{formatDuration(a.durationMs)}</td>
                      <td className="max-w-[280px] truncate px-3 font-mono text-xs text-error" title={a.errorMessage ?? undefined}>
                        {a.errorCode ?? ''}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </TabsContent>

        <TabsContent value="events">
          {!events.data ? (
            <LoadingSkeleton rows={4} />
          ) : (
            <div className="grid gap-x-10 gap-y-8 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
              <section>
                <SectionHeading title="Timeline" />
                <ActivityTimeline events={events.data.data} />
              </section>
              <section className="min-w-0">
                <SectionHeading title="Event log" />
                <LogViewer events={events.data.data} />
              </section>
            </div>
          )}
        </TabsContent>

        <TabsContent value="result">
          {result.error ? (
            <ErrorState error={result.error} />
          ) : !result.data ? (
            <LoadingSkeleton rows={4} />
          ) : (
            <div className="flex flex-col gap-8">
              <section>
                <SectionHeading
                  title="Summary"
                  description={`Produced by attempt ${result.data.attemptId.slice(0, 8)} at ${formatDateTime(result.data.createdAt)}`}
                />
                <ResultPreview result={result.data} />
              </section>
              {result.data.artifact ? (
                <section>
                  <SectionHeading title="Artifact" />
                  <dl className="max-w-xl">
                    <Property label="File" mono>
                      {result.data.artifact.fileName}
                    </Property>
                    <Property label="Type" mono>
                      {result.data.artifact.contentType}
                    </Property>
                    <Property label="Size">{formatBytes(result.data.artifact.sizeBytes)}</Property>
                    <Property label="SHA-256" mono>
                      {result.data.artifact.sha256}
                    </Property>
                  </dl>
                </section>
              ) : null}
              <section className="min-w-0">
                <SectionHeading title="Raw result" />
                <JSONViewer value={result.data.summary} defaultOpen={1} />
              </section>
            </div>
          )}
        </TabsContent>
      </Tabs>

      <ConfirmDialog
        open={confirm !== null}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={confirm === 'cancel' ? 'Cancel task?' : 'Retry task?'}
        description={confirm === 'cancel' ? 'The task will be removed from the queue and will not run.' : 'The task will be queued again with a fresh retry budget. Previous attempts are kept.'}
        confirmLabel={confirm === 'cancel' ? 'Cancel task' : 'Retry task'}
        destructive={confirm === 'cancel'}
        pending={cancel.isPending || retry.isPending}
        onConfirm={() => (confirm === 'cancel' ? cancel : retry).mutate(t.id, { onSettled: () => setConfirm(null) })}
      />
    </>
  );
}

function BackLink() {
  return (
    <Link to="/tasks" className="mb-4 inline-flex items-center gap-1 text-xs text-fg-2 hover:text-fg">
      <ArrowLeft className="size-3.5" /> Tasks
    </Link>
  );
}
