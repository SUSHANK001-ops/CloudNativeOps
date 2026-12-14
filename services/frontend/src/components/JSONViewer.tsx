import { useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';
import { CopyButton } from './CopyButton';

const MAX_STRING = 240;

function Primitive({ value }: { value: unknown }) {
  if (value === null) return <span className="text-fg-3">null</span>;
  if (typeof value === 'number') return <span className="text-accent">{value}</span>;
  if (typeof value === 'boolean') return <span className="text-warning">{String(value)}</span>;
  const s = String(value);
  return <span className="text-success">"{s.length > MAX_STRING ? `${s.slice(0, MAX_STRING)}… (${s.length} chars)` : s}"</span>;
}

function Node({ name, value, depth, defaultOpen }: { name?: string; value: unknown; depth: number; defaultOpen: number }) {
  const isObject = value !== null && typeof value === 'object';
  const [open, setOpen] = useState(depth < defaultOpen);
  const keyLabel: ReactNode = name !== undefined ? <span className="text-fg-2">{name}: </span> : null;

  if (!isObject) {
    return (
      <div className="pl-4">
        {keyLabel}
        <Primitive value={value} />
      </div>
    );
  }
  const entries = Array.isArray(value) ? value.map((v, i) => [String(i), v] as const) : Object.entries(value as Record<string, unknown>);
  const bracket = Array.isArray(value) ? ['[', ']'] : ['{', '}'];
  return (
    <div className={depth > 0 ? 'pl-4' : undefined}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="-ml-4 inline-flex items-center rounded-sm text-left hover:bg-elevated"
      >
        <ChevronRight className={cn('size-3.5 text-fg-3 transition-transform duration-150', open && 'rotate-90')} />
        {keyLabel}
        <span className="text-fg-3">
          {bracket[0]}
          {!open ? ` ${entries.length} ${Array.isArray(value) ? 'items' : 'keys'} ${bracket[1]}` : ''}
        </span>
      </button>
      {open ? (
        <>
          {entries.slice(0, 500).map(([k, v]) => (
            <Node key={k} name={Array.isArray(value) ? undefined : k} value={v} depth={depth + 1} defaultOpen={defaultOpen} />
          ))}
          {entries.length > 500 ? <div className="pl-4 text-fg-3">… {entries.length - 500} more</div> : null}
          <div className="text-fg-3">{bracket[1]}</div>
        </>
      ) : null}
    </div>
  );
}

/** Collapsible, read-only JSON tree. Values are rendered as text, never as HTML. */
export function JSONViewer({ value, defaultOpen = 2, className, maxHeight = 480 }: { value: unknown; defaultOpen?: number; className?: string; maxHeight?: number }) {
  return (
    <div className={cn('relative rounded-md border border-border bg-bg', className)}>
      <div className="absolute right-2 top-2 z-10">
        <CopyButton value={JSON.stringify(value, null, 2)} label="Copy JSON" />
      </div>
      <div className="overflow-auto py-3 pl-6 pr-10 font-mono text-xs leading-5" style={{ maxHeight }}>
        <Node value={value} depth={0} defaultOpen={defaultOpen} />
      </div>
    </div>
  );
}
