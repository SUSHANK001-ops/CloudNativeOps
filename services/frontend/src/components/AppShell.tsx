import { useState, type ReactNode } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { Activity, BarChart3, Gauge, Layers, ListChecks, LogOut, Menu, Plus, Server, Settings, X } from 'lucide-react';
import { useAuth } from '@/lib/auth';
import { useWorkers } from '@/lib/queries';
import { cn } from '@/lib/utils';
import { Button } from './ui/button';
import { StatusDot } from './StatusIndicator';
import { ThemeToggle } from './ThemeToggle';
import { NewTaskDialog } from './NewTaskDialog';

const NAV = [
  { to: '/', label: 'Overview', icon: Gauge, end: true },
  { to: '/tasks', label: 'Tasks', icon: ListChecks },
  { to: '/queues', label: 'Queues', icon: Layers },
  { to: '/workers', label: 'Workers', icon: Server },
  { to: '/metrics', label: 'Metrics', icon: BarChart3 },
];

function Wordmark() {
  return (
    <div className="flex items-center gap-2 px-2">
      <svg viewBox="0 0 32 32" className="size-5" aria-hidden>
        <rect width="32" height="32" rx="7" fill="var(--elevated)" />
        <path d="M9 10h14M16 10v12M11 16h3M18 22h4" stroke="var(--accent)" strokeWidth="2.4" strokeLinecap="round" />
      </svg>
      <span className="text-sm font-semibold tracking-tight text-fg">TaskFlow</span>
    </div>
  );
}

/** Live fleet summary at the foot of the sidebar, from worker heartbeats. */
function FleetStatus() {
  const { data } = useWorkers();
  const workers = data?.data ?? [];
  const healthy = workers.filter((w) => w.status === 'idle' || w.status === 'busy').length;
  const unhealthy = workers.filter((w) => w.status === 'unresponsive').length;
  const tone = data === undefined ? 'muted' : healthy === 0 ? 'error' : unhealthy > 0 ? 'warning' : 'success';
  return (
    <NavLink to="/workers" className="flex items-center gap-2 rounded-md px-2 py-1.5 text-xs text-fg-2 hover:bg-elevated hover:text-fg">
      <StatusDot tone={tone} />
      <span className="tnum">{data === undefined ? 'Checking workers' : `${healthy} worker${healthy === 1 ? '' : 's'} online`}</span>
      {unhealthy > 0 ? <span className="tnum ml-auto text-warning">{unhealthy} stale</span> : null}
    </NavLink>
  );
}

export function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <nav aria-label="Primary" className="flex h-full w-[220px] flex-col gap-1 border-r border-border bg-sidebar px-3 py-4">
      <Wordmark />
      <div className="mt-5 flex flex-col gap-0.5">
        {NAV.map(({ to, label, icon: Icon, end }) => (
          <NavLink
            key={to}
            to={to}
            end={end}
            onClick={onNavigate}
            className={({ isActive }) =>
              cn(
                'flex h-8 items-center gap-2.5 rounded-md px-2 text-sm transition-colors duration-150',
                isActive ? 'bg-elevated font-medium text-fg' : 'text-fg-2 hover:bg-elevated/60 hover:text-fg',
              )
            }
          >
            <Icon className="size-4 shrink-0" strokeWidth={1.75} />
            {label}
          </NavLink>
        ))}
      </div>
      <div className="mt-auto flex flex-col gap-1 border-t border-border pt-3">
        <FleetStatus />
        <NavLink
          to="/settings"
          onClick={onNavigate}
          className={({ isActive }) =>
            cn('flex h-8 items-center gap-2.5 rounded-md px-2 text-sm transition-colors duration-150', isActive ? 'bg-elevated text-fg' : 'text-fg-2 hover:bg-elevated/60 hover:text-fg')
          }
        >
          <Settings className="size-4" strokeWidth={1.75} />
          Settings
        </NavLink>
      </div>
    </nav>
  );
}

function UserMenu() {
  const { user, logout } = useAuth();
  if (!user) return null;
  const initials = user.displayName
    .split(/\s+/)
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger aria-label="Account menu" className="inline-flex size-7 items-center justify-center rounded-full border border-border bg-elevated text-2xs font-semibold text-fg-2 hover:text-fg">
        {initials}
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={6} className="z-50 w-56 rounded-md border border-border bg-elevated p-1 shadow-pop">
          <div className="px-2 py-1.5">
            <p className="truncate text-sm font-medium text-fg">{user.displayName}</p>
            <p className="truncate text-xs text-fg-2">{user.email}</p>
            {user.role === 'ADMIN' ? <p className="mt-1 font-mono text-2xs uppercase tracking-wide text-accent">Administrator</p> : null}
          </div>
          <DropdownMenu.Separator className="my-1 h-px bg-border" />
          <DropdownMenu.Item asChild>
            <NavLink to="/settings" className="flex h-7 items-center gap-2 rounded-sm px-2 text-sm text-fg outline-none data-[highlighted]:bg-accent-soft">
              <Settings className="size-3.5" /> Settings
            </NavLink>
          </DropdownMenu.Item>
          <DropdownMenu.Item
            onSelect={() => void logout()}
            className="flex h-7 cursor-default items-center gap-2 rounded-sm px-2 text-sm text-fg outline-none data-[highlighted]:bg-accent-soft"
          >
            <LogOut className="size-3.5" /> Sign out
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export function Topbar({ onMenu, actions }: { onMenu: () => void; actions?: ReactNode }) {
  const [creating, setCreating] = useState(false);
  return (
    <header className="sticky top-0 z-30 flex h-12 shrink-0 items-center gap-3 border-b border-border bg-bg/95 px-4 lg:px-8">
      <Button variant="ghost" size="icon" className="lg:hidden" aria-label="Open navigation" onClick={onMenu}>
        <Menu />
      </Button>
      <div className="flex items-center gap-1.5 text-xs text-fg-3">
        <Activity className="size-3.5" />
        <span className="hidden sm:inline">Live · refreshes every 5 s</span>
      </div>
      <div className="ml-auto flex items-center gap-2">
        {actions}
        <ThemeToggle />
        <Button variant="primary" size="sm" onClick={() => setCreating(true)}>
          <Plus /> New task
        </Button>
        <UserMenu />
      </div>
      <NewTaskDialog open={creating} onOpenChange={setCreating} />
    </header>
  );
}

export function AppShell() {
  const [mobileNav, setMobileNav] = useState(false);
  const location = useLocation();
  return (
    <div className="flex h-full">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-50 focus:rounded-md focus:bg-elevated focus:px-3 focus:py-2">
        Skip to content
      </a>
      <div className="hidden shrink-0 lg:block">
        <Sidebar />
      </div>
      {mobileNav ? (
        <div className="fixed inset-0 z-40 lg:hidden" role="dialog" aria-modal="true" aria-label="Navigation">
          <div className="absolute inset-0 bg-black/50" onClick={() => setMobileNav(false)} />
          <div className="relative h-full w-[220px]">
            <Sidebar onNavigate={() => setMobileNav(false)} />
            <Button variant="ghost" size="icon" className="absolute right-2 top-3" aria-label="Close navigation" onClick={() => setMobileNav(false)}>
              <X />
            </Button>
          </div>
        </div>
      ) : null}
      <div className="flex min-w-0 flex-1 flex-col">
        <Topbar onMenu={() => setMobileNav(true)} />
        <main id="main" key={location.pathname} className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-[1280px] px-4 py-6 sm:px-6 lg:px-8 lg:py-7">
            <Outlet />
          </div>
        </main>
      </div>
    </div>
  );
}
