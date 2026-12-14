# kubernetes (Phase 2 placeholder)

Helm charts and ArgoCD applications will live here. The mapping from the Phase 1 Compose stack:

| Compose | Kubernetes |
|---|---|
| `auth-service`, `task-service`, `api-gateway`, `frontend` | Deployment + Service. Liveness probe `/health`, readiness probe `/ready` (frontend: `/healthz`) |
| `worker-service` (`--scale`) | Deployment. HPA or KEDA on `taskflow_queue_jobs{state="waiting"}`. `terminationGracePeriodSeconds: 30` (drain timeout is 25 s) |
| `database-migrations` | Job (Helm pre-install/pre-upgrade hook), one per service database |
| `backend` / `data` internal networks | NetworkPolicies: only the gateway reaches auth/task, only task-service and workers reach Redis, and nothing but auth/task reaches PostgreSQL |
| `.env` secrets | Secrets synced from AWS Secrets Manager (External Secrets Operator) |
| Published loopback ports | Ingress (ALB) for the frontend and `/api` only |
| `read_only`, `cap_drop`, non-root | `securityContext`: `readOnlyRootFilesystem`, `runAsNonRoot`, `capabilities.drop: [ALL]`, `allowPrivilegeEscalation: false` |
| `AUTH_SERVICE_URL=http://auth-service:4001` | `http://auth-service.<namespace>.svc.cluster.local:4001` |

Nothing here is applied in Phase 1.
