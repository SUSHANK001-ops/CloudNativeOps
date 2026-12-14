import { useEffect, useState, type ReactNode } from 'react';
import { Search, X } from 'lucide-react';
import { cn } from '@/lib/utils';

/** Search box with debounced output plus slots for filter controls. */
export function FilterToolbar({
  search,
  onSearch,
  placeholder = 'Search',
  children,
  trailing,
}: {
  search: string;
  onSearch: (value: string) => void;
  placeholder?: string;
  children?: ReactNode;
  trailing?: ReactNode;
}) {
  const [draft, setDraft] = useState(search);
  useEffect(() => setDraft(search), [search]);
  useEffect(() => {
    const t = setTimeout(() => {
      if (draft !== search) onSearch(draft.trim());
    }, 300);
    return () => clearTimeout(t);
  }, [draft, search, onSearch]);

  return (
    <div className="flex flex-wrap items-center gap-2 pb-3">
      <div className="relative w-full sm:w-72">
        <Search aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-fg-3" />
        <input
          type="search"
          aria-label={placeholder}
          value={draft}
          placeholder={placeholder}
          onChange={(e) => setDraft(e.target.value)}
          className="h-8 w-full rounded-md border border-border bg-surface pl-8 pr-7 text-sm text-fg placeholder:text-fg-3 hover:border-border-strong focus-visible:border-accent focus-visible:outline-none [&::-webkit-search-cancel-button]:hidden"
        />
        {draft ? (
          <button type="button" aria-label="Clear search" onClick={() => setDraft('')} className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded-sm p-0.5 text-fg-3 hover:text-fg">
            <X className="size-3.5" />
          </button>
        ) : null}
      </div>
      {children}
      <div className={cn('ml-auto flex items-center gap-2', !trailing && 'hidden')}>{trailing}</div>
    </div>
  );
}

/** Segmented multi-select used for status filters. */
export function ToggleChips<T extends string>({ options, value, onChange, ariaLabel }: { options: Array<{ value: T; label: string }>; value: T[]; onChange: (v: T[]) => void; ariaLabel: string }) {
  return (
    <div role="group" aria-label={ariaLabel} className="flex flex-wrap items-center gap-1">
      {options.map((o) => {
        const active = value.includes(o.value);
        return (
          <button
            key={o.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(active ? value.filter((v) => v !== o.value) : [...value, o.value])}
            className={cn(
              'h-7 rounded-md border px-2.5 text-xs transition-colors duration-150',
              active ? 'border-accent/50 bg-accent-soft text-fg' : 'border-border text-fg-2 hover:border-border-strong hover:text-fg',
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
