<div align="center">

# CloudNativeOps — TaskFlow

### A distributed background-job platform, containerized and deployed on AWS with Kubernetes

**React · TypeScript · Node.js · PostgreSQL · Redis/BullMQ · Docker · K3s · AWS EC2 · Caddy · HTTPS**

[![Node.js](https://img.shields.io/badge/Node.js-24-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![Docker](https://img.shields.io/badge/Docker-Containers-2496ED?logo=docker&logoColor=white)](https://www.docker.com/)
[![Kubernetes](https://img.shields.io/badge/Kubernetes-K3s-326CE5?logo=kubernetes&logoColor=white)](https://k3s.io/)
[![AWS](https://img.shields.io/badge/AWS-EC2-FF9900?logo=amazonaws&logoColor=white)](https://aws.amazon.com/ec2/)
[![License](https://img.shields.io/badge/Status-Portfolio%20Project-64748b)](#project-status)

**[Architecture](#architecture) · [Screenshots](#deployment-evidence) · [Local setup](#run-locally-with-docker-compose) · [AWS deployment](#reproduce-the-aws-k3s-deployment) · [Testing](#verification) · [Troubleshooting](#troubleshooting)**

</div>

> **Deployment note (December 2026):** TaskFlow was successfully deployed on a single AWS EC2 instance with K3s, a custom domain, and a Let's Encrypt certificate. Screenshots document that deployment. The EC2 instance may subsequently be terminated to avoid ongoing charges; the domain is **not guaranteed to be live**. This repository's committed Kubernetes manifests must be reconciled with the EC2 backup before the Kubernetes procedure below can be treated as a one-command reproduction. See [Reproducibility status](#reproducibility-status).

## Overview

TaskFlow is a full-stack application for submitting, processing, and monitoring asynchronous jobs. Instead of tying expensive work to a browser request, the application records a task in PostgreSQL, queues work with Redis/BullMQ, processes it in independent worker containers, and reports progress and results in an operations dashboard.

The project demonstrates **application engineering and real infrastructure deployment**: service boundaries, authentication, job lifecycle, persistence, container builds, Kubernetes orchestration, ingress/TLS, debugging, and an end-to-end workload.

### What it does

- Submit **CSV analysis**, **PDF report**, **gzip compression**, and **CPU benchmark** tasks.
- Authenticate users and enforce task ownership and role checks.
- Track task states, attempts, events, results, and worker availability.
- Use a transactional outbox and reconciliation to reduce database/queue inconsistencies.
- Handle duplicate deliveries using idempotency and attempt fencing.
- Run multiple worker replicas and expose health checks, metrics, and structured logs.
- Operate locally with Docker Compose or on a single-node Kubernetes cluster.

## Deployment evidence

All images below are screenshots captured during the December 2026 AWS deployment, not generated mockups.

| TaskFlow operations dashboard | Completed CSV processing job |
|:--:|:--:|
| ![TaskFlow dashboard](assets/screenshots/taskflow-dashboard.png) | ![CSV processing task](assets/screenshots/csv-processing.png) |

| Kubernetes workloads running | Container image build workflow |
|:--:|:--:|
| ![K3s pods](assets/screenshots/kubernetes-pods.png) | ![Container build](assets/screenshots/container-build.png) |

| Custom HTTPS domain | HTTP to HTTPS redirect |
|:--:|:--:|
| ![HTTPS domain](assets/screenshots/https-domain.png) | ![308 redirect](assets/screenshots/http-redirect.png) |

**Verified deployment observations:** K3s node ready; PostgreSQL and Redis running with bound persistent-volume claims; API gateway, auth, task, and frontend services running; **three worker replicas** running; database migration job completed; a real CSV task reached `COMPLETED`; HTTPS certificate issued; HTTP returned a `308` redirect to HTTPS. These are **point-in-time observations**, not continuous availability or load-test guarantees.

## Architecture

```mermaid
flowchart TB
    U[Browser] -->|HTTPS| C[Caddy reverse proxy / TLS]
    C --> F[React SPA / Nginx frontend]
    F -->|/api| G[API gateway]
    G --> A[Auth service]
    G --> T[Task service]
    A --> P[(PostgreSQL 16)]
    T --> P
    T -->|outbox relay| R[(Redis / BullMQ)]
    R --> W1[Worker replica 1]
    R --> W2[Worker replica 2]
    R --> W3[Worker replica 3]
    W1 -->|task lifecycle API| T
    W2 -->|task lifecycle API| T
    W3 -->|task lifecycle API| T
    subgraph AWS EC2 — Ubuntu 24.04 / K3s
      C
      F
      G
      A
      T
      P
      R
      W1
      W2
      W3
    end
```

**Production-demo topology:** One EC2 VM hosts K3s, the services, and the data volumes. Caddy runs on the VM and terminates HTTPS; the frontend Nginx proxies API traffic into the cluster. This is **not** a highly available multi-node architecture and does **not** use EKS, RDS, ElastiCache, or Argo CD.

| Component | Responsibility |
|---|---|
| Frontend | React 19 / Vite 7 operations console, served by Nginx |
| API gateway | Routing, JWT verification, rate limiting, request IDs, OpenAPI |
| Auth service | Accounts, sessions, access and refresh tokens |
| Task service | Task lifecycle, outbox, queue reconciliation, metrics |
| Worker service | BullMQ consumers; CPU work in worker threads |
| PostgreSQL 16 | Persistent auth and task databases |
| Redis 7.4 | BullMQ queues and worker coordination |
| K3s | Kubernetes workloads, services, storage, restart management |
| Caddy | HTTPS certificate management and HTTP → HTTPS redirect |

## Technology stack

| Layer | Technology |
|---|---|
| UI | React 19, TypeScript, Vite, Tailwind CSS, TanStack Query/Table |
| API | Node.js 24, Express 5, TypeScript, Zod |
| Persistence | PostgreSQL 16, Prisma 6 |
| Background jobs | Redis 7.4, BullMQ 5, worker threads |
| Local orchestration | Docker Compose v2 |
| Container distribution | GitHub Container Registry (`ghcr.io`) |
| Cloud infrastructure | AWS EC2, Ubuntu 24.04, EBS |
| Container orchestration | K3s (single-node Kubernetes) |
| DNS and HTTPS | Cloudflare DNS, Caddy, Let's Encrypt |
| CI | GitHub Actions container build/publish workflows (where configured) |
| Testing and observability | Vitest, Supertest, k6, Prometheus-format metrics, JSON logs |

## Repository structure

```text
CloudNativeOps/
├── services/
│   ├── frontend/
│   ├── api-gateway/
│   ├── auth-service/
│   ├── task-service/
│   └── worker-service/
├── packages/              # shared types, utilities, config
├── scripts/               # environment generation and migrations
├── kubernetes/base/       # Kubernetes YAML; sync required (see below)
├── docs/                  # architecture, ADRs, API and runbooks
├── tests/                 # smoke, integration and load tests
├── docker-compose.yml
└── README.md
```

## Run locally with Docker Compose

**Requirements:** Git, Docker Engine/Desktop with Compose v2, and Node.js 22.12+ for the environment generator. Allow Docker enough RAM for the full stack.

```bash
git clone https://github.com/SUSHANK001-ops/CloudNativeOps.git
cd CloudNativeOps
npm run env:generate
docker compose build
docker compose up -d
docker compose ps
```

Wait for the services to become healthy, then open:

- **Frontend:** http://localhost:3000
- **API documentation:** http://localhost:8080/api/docs

Register a user, open **New task**, and submit a CSV file. To run three workers locally:

```bash
docker compose up -d --scale worker-service=3
docker compose ps
```

To stop the local stack while **preserving volumes**:

```bash
docker compose down
```

> Do not use `docker compose down -v` unless you intentionally want to delete local PostgreSQL and Redis data. Never commit the generated `.env` file.

## Reproduce the AWS K3s deployment

This section documents the **deployment sequence used for the demo**. It is a practical runbook, but the GitHub Kubernetes manifests must first be synchronized with the backed-up, successfully deployed manifests. All commands below assume a new deployment with your own hostnames, credentials, IPs, and resource names.

### 1. Provision a VM

Create an Ubuntu 24.04 EC2 instance in your preferred region. The documented demo used a **t3.large (2 vCPU / 8 GiB RAM)** with **30 GiB EBS**, in `ap-south-1`. This is a demo sizing example, not a benchmarked minimum or production recommendation.

- Allow **SSH/22 only from your own IP**.
- Allow **HTTP/80 and HTTPS/443** for public access.
- Do **not** publicly expose PostgreSQL (5432), Redis (6379), or internal application ports.
- Attach an SSH key and confirm that you can connect.
- Budget for compute, EBS, and any other chargeable resources; shut them down after testing.

Connect:

```bash
ssh -i /path/to/your-key.pem ubuntu@YOUR_EC2_PUBLIC_IP
```

### 2. Install K3s without bundled Traefik

```bash
sudo apt-get update
sudo apt-get install -y curl ca-certificates
curl -sfL https://get.k3s.io | sudo sh -s - --disable traefik
sudo k3s kubectl get nodes -o wide
sudo k3s kubectl get storageclass
```

The demo used the K3s local-path StorageClass. **Its volumes are tied to the node**; this is not shared or highly available storage.

### 3. Prepare manifests and container images

Clone the repository and ensure **all** deployment and service manifests exist in `kubernetes/base/` before applying them. The original EC2 backup contains the working deployment manifests; see [Reproducibility status](#reproducibility-status).

```bash
git clone https://github.com/SUSHANK001-ops/CloudNativeOps.git
cd CloudNativeOps
sudo k3s kubectl kustomize kubernetes/base
```

Verify that the output includes the namespace, Postgres, Redis, migrations, **frontend**, **gateway**, **auth**, **task**, and **worker** resources. If any are missing, **stop and reconcile the manifests**; do not assume a partial `kubectl apply -k` will deploy the full system.

Images must be published to a registry accessible by the cluster, such as the repository's `ghcr.io/sushank001-ops/taskflow-*` images. Inspect the image tags in the YAML and use a consistent tested release or image digest rather than relying on mutable `latest` tags. If images are private, configure an image-pull secret.

### 4. Provision secrets safely

The demo used a manually created Kubernetes Secret named `taskflow-secrets`, containing these **exact keys**:

```text
POSTGRES_SUPERUSER_PASSWORD
AUTH_DB_PASSWORD
TASK_DB_PASSWORD
REDIS_PASSWORD
JWT_ACCESS_SECRET
INTERNAL_SERVICE_TOKEN
```

Generate strong, independent random values and store them **outside Git**. Use your own private secret file or secrets manager to populate the Secret. Never paste secret values into terminal screenshots, public issues, or README examples. The application may also need configuration such as secure cookies and the correct public origin for HTTPS.

### 5. Apply the stack in dependency order

After verifying the complete manifests and secret references:

```bash
sudo k3s kubectl apply -f kubernetes/base/namespace.yaml
# Create taskflow-secrets privately in the taskflow namespace.
sudo k3s kubectl apply -k kubernetes/base
sudo k3s kubectl get pods,svc,pvc -n taskflow
sudo k3s kubectl get jobs -n taskflow
```

Check that PostgreSQL and Redis are ready, their PVCs are `Bound`, the database migration job has completed successfully, and the application Deployments are available. **A new PostgreSQL data directory is initialized only on first startup**; correcting an init script later does not automatically rerun it against existing data.

```bash
sudo k3s kubectl get statefulsets,deployments,jobs,pvc -n taskflow
sudo k3s kubectl logs -n taskflow job/database-migrations
sudo k3s kubectl rollout status -n taskflow deployment/api-gateway
sudo k3s kubectl rollout status -n taskflow deployment/frontend
```

### 6. Expose the frontend and configure DNS

Create a DNS `A` record for **your own subdomain**, pointing to the EC2 public IP. The original demo used `taskflow.sushanka.com.np`, but you must use a domain you control. For Cloudflare, the initial setup used **DNS only**.

The documented deployment used a **frontend ClusterIP Service** and host-installed Caddy. Verify the actual Kubernetes Service port; **the Service port and the container targetPort are different concepts**:

```bash
sudo k3s kubectl get svc frontend -n taskflow -o wide
sudo k3s kubectl get svc frontend -n taskflow -o jsonpath='{.spec.ports[*].port}{"\n"}'
```

Install Caddy using its official Ubuntu/Debian installation instructions, then configure `/etc/caddy/Caddyfile`:

```caddyfile
YOUR_SUBDOMAIN.example.com {
    reverse_proxy FRONTEND_CLUSTER_IP:FRONTEND_SERVICE_PORT
}
```

Replace both placeholders with the **actual** values from `kubectl get svc`. The demo used a cluster-internal frontend address; this is a single-node shortcut, **not a durable service-discovery solution** if the Service is recreated. For a more maintainable deployment, move ingress into Kubernetes or implement stable upstream discovery.

```bash
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy
curl -I http://YOUR_SUBDOMAIN.example.com
curl -I https://YOUR_SUBDOMAIN.example.com
curl -fsS https://YOUR_SUBDOMAIN.example.com/healthz
```

Caddy obtains and renews certificates when the domain resolves correctly and inbound ports 80/443 are reachable. Verify **both** HTTPS content and the redirect; an HTTP `308` alone does not prove the upstream is healthy.

### 7. Test the actual workload

Register and log in through the frontend, submit a CSV-processing task, and confirm it completes. Check the workers:

```bash
sudo k3s kubectl get pods -n taskflow
sudo k3s kubectl logs -n taskflow deployment/worker-service --tail=100 --prefix
sudo k3s kubectl get pvc -n taskflow
```

For the documented run, a CSV task was accepted, picked up by a worker, and logged as completed. **This validates one real execution path**, not every failure mode or throughput claim.

## Verification

| Check | What success looks like |
|---|---|
| Kubernetes node | `Ready` |
| Persistent storage | PostgreSQL and Redis PVCs `Bound` |
| Database setup | Migration Job `Complete` |
| Application services | Frontend, gateway, auth and task Deployments available |
| Worker replicas | Three `Ready` workers in the demo |
| Job execution | CSV task reaches `COMPLETED` |
| HTTPS | Valid certificate and successful HTTPS response |
| Redirect | HTTP request receives `308` to HTTPS |

For deeper automated tests, see the repository's existing test scripts and [`docs/runbooks/testing.md`](docs/runbooks/testing.md). The original local project includes unit, integration, stack, resilience, and k6 test tooling; **do not infer that all suites were rerun on AWS**.

## Troubleshooting

| Symptom | Cause observed / diagnostic approach |
|---|---|
| Frontend Nginx fails to resolve the API gateway | Docker's `127.0.0.11` DNS resolver does not apply inside K3s. Use the pod resolver from `/etc/resolv.conf`. |
| `/api` returns `502` | Confirm the gateway's full Kubernetes DNS name (`api-gateway.taskflow.svc.cluster.local`) and service port. |
| UI blank on HTTP | `crypto.randomUUID()` is restricted to secure contexts; use HTTPS or a compatible UUID implementation. |
| Database missing | Check the Postgres init script, database roles, PVC state, and migration logs. The demo corrected an `AUTH_DB_PASSWORD` variable typo. |
| HTTPS redirect works but site returns `502` | Caddy may target the **container** port rather than the Kubernetes **Service** port. Verify `kubectl get svc frontend -o yaml`. |
| Job stays pending | Inspect Redis connectivity, worker pods, BullMQ logs, and task-service outbox/reconciliation logs. |
| Image pull errors | Confirm image name, tag, registry visibility, and credentials. |

Useful commands:

```bash
sudo k3s kubectl get all -n taskflow
sudo k3s kubectl describe pod POD_NAME -n taskflow
sudo k3s kubectl logs deployment/task-service -n taskflow --tail=100
sudo journalctl -u caddy -n 100 --no-pager
```

## Security and limitations

- Use generated credentials and **never commit** `.env`, Kubernetes Secret YAML containing values, or EC2 backup archives.
- Keep databases internal; restrict SSH and audit security groups.
- HTTPS terminates at Caddy in the demonstrated setup; traffic inside the single-node cluster is not automatically mTLS.
- K3s local-path PVCs are **not multi-node HA**; establish database backups before relying on persistent data.
- A single EC2 instance is a **single point of failure**.
- Three worker replicas demonstrate horizontal worker scaling **within one node**, not infrastructure-level high availability.
- Consider resource limits, monitoring, image scanning, network policies, automated backups, and externalized secrets before production use.

## Reproducibility status

The successful Kubernetes deployment included resources that were created or modified on the EC2 instance. At the time this README was prepared, the committed [`kubernetes/base/kustomization.yaml`](kubernetes/base/kustomization.yaml) did **not** list the frontend, gateway, task, or worker manifests, even though the running EC2 cluster included them. A backup of the deployed manifests was taken before infrastructure cleanup.

**Before declaring the AWS installation fully reproducible:**

1. Compare the backed-up `cloudnativeops-kubernetes/base/` directory with the GitHub `kubernetes/base/` directory.
2. Commit the missing manifests and reconcile Service types/ports and Caddy upstream configuration.
3. Verify the Postgres init script uses `AUTH_DB_PASSWORD` consistently.
4. Remove any real secrets, cluster-generated fields, IPs, and machine-specific values from committed YAML.
5. Run `kubectl kustomize` and test on a **fresh** K3s cluster with new secrets and clean volumes.
6. Pin container images to known-good release tags or digests and document how to publish them.

This section is intentionally transparent: **the application was deployed and tested; the fully automated rebuild has not yet been reverified from GitHub alone.**

## Teardown and cost control

After saving code, manifests, screenshots, and any needed database backups, terminate the dedicated demo EC2 instance. Confirm that its EBS volume has `DeleteOnTermination=true`; otherwise remove the unused volume separately. Review associated Elastic IPs, snapshots, load balancers, and security groups before deleting them. Do not delete shared resources. Remove or update obsolete DNS records after teardown.

> AWS resources incur charges while provisioned. The screenshots in this repository preserve evidence of the demo without requiring a continuously running instance.

## Further documentation

- [Architecture documentation](docs/architecture/README.md)
- [API guide](docs/api/README.md)
- [Local deployment](docs/runbooks/local-deployment.md)
- [Worker scaling](docs/runbooks/worker-scaling.md)
- [Failure recovery](docs/runbooks/failure-recovery.md)
- [Testing](docs/runbooks/testing.md)
- [Architecture decision records](docs/decisions)

## Project status

**Implemented:** full-stack job platform, Docker Compose workflow, containerized services, K3s deployment on AWS EC2, PostgreSQL/Redis persistence, three worker replicas, a verified CSV-processing task, custom DNS and HTTPS.

**Not claimed:** multi-node HA, EKS, Terraform-managed infrastructure, Argo CD GitOps, automated Kubernetes provisioning, production SLOs, or a fresh-cluster rebuild from the current GitHub manifests.

## Author

**Sushanka Lamichhane** — Software Developer | Cloud & DevOps

[GitHub](https://github.com/SUSHANK001-ops) · [Portfolio](https://sushanka.com.np)

---

<div align="center"><sub>Built to explore reliable distributed job processing and practical cloud-native deployment.</sub></div>
