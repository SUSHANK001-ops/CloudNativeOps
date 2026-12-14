/**
 * Public route table. Every entry maps a public prefix to an upstream and the
 * path the upstream expects. Nothing outside this table is reachable.
 */
export type Upstream = 'auth' | 'task';

export interface RouteEntry {
  prefix: string;
  upstream: Upstream;
  /** Upstream path prefix that replaces `/api`. */
  rewriteTo: string;
}

export const ROUTES: RouteEntry[] = [
  { prefix: '/api/v1/auth', upstream: 'auth', rewriteTo: '/v1/auth' },
  { prefix: '/api/v1/users', upstream: 'auth', rewriteTo: '/v1/users' },
  { prefix: '/api/v1/tasks', upstream: 'task', rewriteTo: '/v1/tasks' },
  { prefix: '/api/v1/queues', upstream: 'task', rewriteTo: '/v1/queues' },
  { prefix: '/api/v1/workers', upstream: 'task', rewriteTo: '/v1/workers' },
  { prefix: '/api/v1/metrics', upstream: 'task', rewriteTo: '/v1/metrics' },
];

/** Endpoints reachable without an access token. */
export const PUBLIC_PATHS = new Set(['/api/v1/auth/register', '/api/v1/auth/login', '/api/v1/auth/refresh', '/api/v1/auth/logout']);

/** Endpoints that get the stricter brute-force limiter. */
export const CREDENTIAL_PATHS = new Set(['/api/v1/auth/register', '/api/v1/auth/login']);

export function matchRoute(path: string): RouteEntry | undefined {
  return ROUTES.find((r) => path === r.prefix || path.startsWith(`${r.prefix}/`));
}

/** Low-cardinality label for metrics: the route prefix plus the next segment kind. */
export function routeGroup(path: string): string {
  const route = matchRoute(path);
  if (!route) return path.startsWith('/api/') ? 'unmatched' : path;
  const rest = path.slice(route.prefix.length).split('/').filter(Boolean);
  const normalised = rest.map((seg) => (/^[0-9a-f-]{36}$/i.test(seg) ? ':id' : seg)).slice(0, 3);
  return [route.prefix, ...normalised].join('/');
}
