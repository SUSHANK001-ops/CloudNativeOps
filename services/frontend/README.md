# frontend

The TaskFlow operations console: React 19, TypeScript, Vite, Tailwind CSS 4, shadcn/ui-style components on Radix primitives, TanStack Query and Table, React Hook Form with Zod, Recharts and Lucide icons.

In Docker, it is served by unprivileged nginx on port 8080 (host `127.0.0.1:3000`), which reverse-proxies `/api` to the gateway. The browser talks to a single origin, so the `SameSite=Strict` refresh cookie works and CORS is not involved.

## Pages

| Route | Content (all from live API data) |
|---|---|
| `/login`, `/register` | Forms with field-level validation and server error mapping |
| `/` | Task counts, success rate, avg/p95 duration, queue depth, worker health; throughput, success-rate and queue charts; recent tasks; recent events |
| `/tasks` | Server-side search, status/type filters, sorting, pagination; copy ID; row actions (view, retry, cancel) |
| `/tasks/:id` | Tabs: Overview (properties, input JSON), Execution (attempts), Events (timeline and log view), Result (typed preview, artifact metadata, raw JSON); download |
| `/queues` | Per-queue waiting/active/delayed, 24 h outcomes, rate, average wait, consumer count; depth charts |
| `/workers` | Per-replica status from heartbeats, slots, counters, rate, average execution, memory, last heartbeat |
| `/metrics` | Throughput, success/failure rate, duration (avg/p95, per type), queue depth, worker activity, API latency |
| `/settings` | Profile, theme (light/dark/system), password change, sessions, sign out everywhere |

Live data is refreshed by polling: every 1.5 s on a running task, every 5 s for lists and stats, every 15 s for charts. Polling was chosen over SSE so that it keeps working unchanged through nginx, the gateway and a future ingress.

## Design system

Tokens are CSS variables in `src/styles.css`, mapped into Tailwind with `@theme inline`. The dark theme uses the specified palette. The light theme darkens the same hues for contrast on white.

- **Type:** Inter Variable for the interface, JetBrains Mono for IDs, timestamps and code. Titles are 24 px, body 13 px, metrics 28 px with tabular numbers.
- **Layout:** 220 px sidebar, 48 px top bar, 1280 px max content width, 4/8 px spacing, radii of 4–8 px.
- **Status:** always a dot plus a text label, so colour is never the only signal. Motion is limited to 150 ms colour transitions and a status pulse, and `prefers-reduced-motion` disables it.
- **Fonts:** self-hosted via Fontsource, so no third-party requests are made.

## Development

```bash
npm run dev -w @taskflow/frontend     # http://localhost:5173, proxies /api to http://localhost:8080
npm run build -w @taskflow/frontend
```
