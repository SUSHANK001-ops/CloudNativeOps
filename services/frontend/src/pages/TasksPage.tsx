import { useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { createColumnHelper, getCoreRowModel, useReactTable, type SortingState } from '@tanstack/react-table';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { Eye, MoreHorizontal, RotateCcw, XCircle } from 'lucide-react';
import { TASK_STATUSES, TASK_TYPES, TASK_TYPE_LABELS, canCancel, canRetry, type TaskStatus, type TaskSummaryDto, type TaskType } from '@taskflow/shared-types';
import { PageHeader } from '@/components/PageHeader';
import { DataTable, Pagination } from '@/components/DataTable';
import { FilterToolbar, ToggleChips } from '@/components/FilterToolbar';
import { EmptyState, ErrorState } from '@/components/States';
import { TaskStatusIndicator, TASK_LABEL } from '@/components/StatusIndicator';
import { CopyButton } from '@/components/CopyButton';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Select } from '@/components/ui/select';
import { useScope, useTaskAction, useTasks } from '@/lib/queries';
import { formatDateTime, formatDuration, shortId, typeLabel } from '@/lib/format';

const col = createColumnHelper<TaskSummaryDto>();

function RowActions({ task, onCancel, onRetry }: { task: TaskSummaryDto; onCancel: () => void; onRetry: () => void }) {
  const navigate = useNavigate();
  const item = 'flex h-7 cursor-default items-center gap-2 rounded-sm px-2 text-sm text-fg outline-none data-[highlighted]:bg-accent-soft data-[disabled]:opacity-40';
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        aria-label={`Actions for task ${shortId(task.id)}`}
        onClick={(e) => e.stopPropagation()}
        className="inline-flex size-7 items-center justify-center rounded-md text-fg-3 hover:bg-elevated hover:text-fg"
      >
        <MoreHorizontal className="size-4" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={4} onClick={(e) => e.stopPropagation()} className="z-50 w-40 rounded-md border border-border bg-elevated p-1 shadow-pop">
          <DropdownMenu.Item className={item} onSelect={() => navigate(`/tasks/${task.id}`)}>
            <Eye className="size-3.5" /> View details
          </DropdownMenu.Item>
          <DropdownMenu.Item className={item} disabled={!canRetry(task.status)} onSelect={onRetry}>
            <RotateCcw className="size-3.5" /> Retry
          </DropdownMenu.Item>
          <DropdownMenu.Item className={`${item} text-error`} disabled={!canCancel(task.status)} onSelect={onCancel}>
            <XCircle className="size-3.5" /> Cancel
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export function TasksPage() {
  const navigate = useNavigate();
  const scope = useScope();
  const [params, setParams] = useSearchParams();
  const page = Number(params.get('page') ?? 1) || 1;
  const q = params.get('q') ?? '';
  const status = (params.get('status')?.split(',').filter(Boolean) ?? []) as TaskStatus[];
  const type = (params.get('type') ?? 'all') as TaskType | 'all';
  const sorting: SortingState = [{ id: params.get('sortBy') ?? 'createdAt', desc: (params.get('sortOrder') ?? 'desc') === 'desc' }];
  const [confirm, setConfirm] = useState<{ kind: 'cancel' | 'retry'; task: TaskSummaryDto } | null>(null);
  const cancel = useTaskAction('cancel');
  const retry = useTaskAction('retry');

  const update = (next: Record<string, string | null>) => {
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries(next)) {
      if (v === null || v === '') p.delete(k);
      else p.set(k, v);
    }
    if (!('page' in next)) p.delete('page');
    setParams(p, { replace: true });
  };

  const query = useTasks({
    page,
    pageSize: 25,
    q: q || undefined,
    status: status.length ? status : undefined,
    type: type === 'all' ? undefined : type,
    sortBy: sorting[0]!.id,
    sortOrder: sorting[0]!.desc ? 'desc' : 'asc',
    scope,
  });

  const columns = useMemo(
    () => [
      col.accessor('id', {
        header: 'Task ID',
        enableSorting: false,
        cell: (c) => (
          <div className="flex items-center gap-1">
            <span className="font-mono text-xs text-fg" title={c.getValue()}>
              {shortId(c.getValue())}
            </span>
            <CopyButton value={c.getValue()} label="Copy task ID" className="opacity-0 focus-visible:opacity-100 group-hover:opacity-100" />
            {c.row.original.name ? <span className="ml-1 max-w-[180px] truncate text-fg-2">{c.row.original.name}</span> : null}
          </div>
        ),
      }),
      col.accessor('type', { header: 'Type', cell: (c) => <span className="text-fg-2">{typeLabel(c.getValue())}</span> }),
      col.accessor('status', {
        header: 'Status',
        cell: (c) => (
          <div className="flex items-center gap-2">
            <TaskStatusIndicator status={c.getValue()} />
            {c.getValue() === 'PROCESSING' ? <span className="tnum text-2xs text-fg-3">{c.row.original.progress}%</span> : null}
          </div>
        ),
      }),
      col.accessor('queue', { header: 'Queue', enableSorting: false, cell: (c) => <span className="font-mono text-xs text-fg-2">{c.getValue()}</span> }),
      col.accessor('createdAt', { header: 'Created', cell: (c) => <span className="tnum text-fg-2">{formatDateTime(c.getValue())}</span> }),
      col.accessor('startedAt', { header: 'Started', cell: (c) => <span className="tnum text-fg-2">{formatDateTime(c.getValue())}</span> }),
      col.accessor('durationMs', { header: 'Duration', meta: { align: 'right' }, cell: (c) => <span className="text-fg-2">{formatDuration(c.getValue())}</span> }),
      col.accessor('attemptCount', {
        header: 'Attempts',
        meta: { align: 'right' },
        cell: (c) => (
          <span className={c.getValue() > 1 ? 'text-warning' : 'text-fg-2'}>
            {c.getValue()}/{c.row.original.maxAttempts}
          </span>
        ),
      }),
      col.display({
        id: 'actions',
        header: () => <span className="sr-only">Actions</span>,
        meta: { align: 'right', className: 'w-10' },
        cell: (c) => (
          <RowActions task={c.row.original} onCancel={() => setConfirm({ kind: 'cancel', task: c.row.original })} onRetry={() => setConfirm({ kind: 'retry', task: c.row.original })} />
        ),
      }),
    ],
    [],
  );

  const table = useReactTable({
    data: query.data?.data ?? [],
    columns,
    getCoreRowModel: getCoreRowModel(),
    manualSorting: true,
    manualPagination: true,
    state: { sorting },
    onSortingChange: (updater) => {
      const next = typeof updater === 'function' ? updater(sorting) : updater;
      const s = next[0];
      update({ sortBy: s?.id ?? null, sortOrder: s ? (s.desc ? 'desc' : 'asc') : null });
    },
  });

  const filtered = Boolean(q || status.length || type !== 'all');
  const pagination = query.data?.pagination;

  return (
    <>
      <PageHeader title="Tasks" description={scope === 'all' ? 'All tasks across users (administrator view).' : 'Tasks you have submitted.'} />
      <FilterToolbar search={q} onSearch={(v) => update({ q: v })} placeholder="Search by name or full task ID">
        <Select<TaskType | 'all'>
          value={type}
          onChange={(v) => update({ type: v === 'all' ? null : v })}
          ariaLabel="Filter by type"
          className="w-44"
          options={[{ value: 'all', label: 'All types' }, ...TASK_TYPES.map((t) => ({ value: t, label: TASK_TYPE_LABELS[t] }))]}
        />
        <ToggleChips ariaLabel="Filter by status" options={TASK_STATUSES.map((s) => ({ value: s, label: TASK_LABEL[s] }))} value={status} onChange={(v) => update({ status: v.join(',') })} />
      </FilterToolbar>

      {query.error ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : (
        <>
          <DataTable
            table={table}
            loading={query.isPending}
            onRowClick={(t) => navigate(`/tasks/${t.id}`)}
            empty={
              filtered ? (
                <EmptyState title="No tasks match these filters" description="Clear the search or status filters to see more." />
              ) : (
                <EmptyState title="No tasks yet" description="Use New task in the top bar to submit a CSV, PDF, compression or benchmark job." />
              )
            }
          />
          {pagination && pagination.total > 0 ? (
            <Pagination page={pagination.page} totalPages={pagination.totalPages} total={pagination.total} pageSize={pagination.pageSize} onPage={(p) => update({ page: String(p) })} />
          ) : null}
        </>
      )}

      <ConfirmDialog
        open={confirm !== null}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={confirm?.kind === 'cancel' ? 'Cancel task?' : 'Retry task?'}
        description={
          confirm?.kind === 'cancel'
            ? `Task ${confirm ? shortId(confirm.task.id) : ''} will be removed from the queue and will not run.`
            : `Task ${confirm ? shortId(confirm.task.id) : ''} will be queued again with a fresh retry budget. Previous attempts are kept.`
        }
        confirmLabel={confirm?.kind === 'cancel' ? 'Cancel task' : 'Retry task'}
        destructive={confirm?.kind === 'cancel'}
        pending={cancel.isPending || retry.isPending}
        onConfirm={() => {
          if (!confirm) return;
          const action = confirm.kind === 'cancel' ? cancel : retry;
          action.mutate(confirm.task.id, { onSettled: () => setConfirm(null) });
        }}
      />
    </>
  );
}
