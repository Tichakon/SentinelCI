# SentinelCI

**SentinelCI** is a standalone security scanning web application for running `.gitlab-ci.yml` pipelines against any Git repository inside hardened, isolated Docker containers. It streams live job logs over SSE, extracts incremental artifacts and read-only report summaries (including EOL/EOS detection), and syncs findings directly to **DefectDojo** and **SonarQube**.

> **Documentation in Thai:**
> - **User Guide:** [`apps/web/content/USER_GUIDE.md`](./apps/web/content/USER_GUIDE.md) (rendered live in the web app at `/guide`)
> - **Deployment Guide:** [`docs/DEPLOYMENT.md`](./docs/DEPLOYMENT.md)
> - **User Matrix:** [`docs/USER_MATRIX.md`](./docs/USER_MATRIX.md)
> - **Requirement Spec:** [`docs/REQUIREMENTS.md`](./docs/REQUIREMENTS.md)

---

## Key Features

- **GitLab CI Pipeline Engine (`packages/pipeline-core`)**
  - Supports `.gitlab-ci.yml` parsing, `include: local`, `extends`, stages, variables, and security policy validation.
  - Manage custom or Git-synced pipeline templates from `/templates` with a Monaco YAML editor and live validation.
- **Hardened Sandbox Execution (`apps/worker`)**
  - Runs each scan job in an isolated container (`Privileged: false`, `CapDrop: ALL`, `no-new-privileges:true`, `ReadonlyRootfs: true`).
  - Communicates with Docker exclusively through `tecnativa/docker-socket-proxy` (`EXEC=0`, `SWARM=0`, `SECRETS=0`, `BUILD=0`).
  - Job containers attach to an internal `scanner_jobs` network with outbound traffic restricted through a **Squid Egress Allowlist Proxy** synced dynamically from `/settings`.
- **Live Logs, Incremental Artifacts & Report Summary**
  - Real-time job log streaming via Redis Pub/Sub + Server-Sent Events (SSE) with automatic secret redaction (`[MASKED]`).
  - Incremental artifact extraction as each job completes, with downloads and sandboxed `.html` report preview.
  - Read-only parsers for **SARIF 2.1.0**, **Semgrep JSON**, **Trivy JSON** (vulnerabilities, misconfigurations, and secrets), **Gitleaks JSON**, and **SonarQube** issues.
  - Offline **EOL / EOS detection** for runtimes, Docker base images, and frameworks powered by `endoflife.date` snapshots.
  - **Project readiness** check for missing lockfiles, committed `.env` files and missing ignore files.
- **Projects, Groups & Bulk Git Import**
  - Automatic project grouping by Git URL with custom Project Groups and dashboard metrics based on each project's latest completed scan.
  - Bulk import repositories from GitHub, GitLab, and self-hosted Git providers using Personal Access Tokens with SSRF protection.
  - Sparse-checkout `ignorePaths` support for repositories with oversized paths or excluded folders.
- **Encrypted Credentials Vault (`packages/db`)**
  - Stores Git PATs, SSH keys, DefectDojo tokens, and scanner secrets encrypted at rest with **AES-256-GCM** (`VAULT_MASTER_KEY`).
  - Supports credential rotation, connection testing, usage checks, and expiration metadata.
- **Schedules, Comparison & Notifications**
  - Daily or weekly scans per project, comparison with the previous scan, and messages by webhook, Microsoft Teams or email.
- **DefectDojo & SonarQube Integrations**
  - Automatically imports scan reports into DefectDojo (`/api/v2/import-scan/`) and exports Engagement Reports in **HTML**, **PDF**, and **CSV**.
  - Optional local Docker Compose profiles (`dev-dojo` and `dev-sonar`) for end-to-end testing on a single machine.
- **Automated Disk Maintenance**
  - Periodic orphan workspace cleanup (`WORKSPACE_ORPHAN_MAX_AGE_HOURS`) and optional artifact retention (`ARTIFACT_RETENTION_DAYS`) that always preserves each project's latest completed scan.

---

## Architecture

```text
+-------------------+        +-------------------+        +-------------------+
|   Web (Next.js)   | -----> |   API (Fastify)   | -----> | PostgreSQL / Redis|
|   Host port 3010  |  HTTP  |   Host port 4000  |        |  scanner_internal |
+-------------------+  +SSE  +-------------------+        +-------------------+
                                                                    ^
                                                                    | BullMQ
                                                          +-------------------+
                                                          |  Worker (Node.js) |
                                                          +-------------------+
                                                             |             |
                                        scanner_internal     |             | creates jobs on
                                                             v             v
                                                   +---------------+  +------------------+
                                                   | docker-proxy  |  |  Job Containers  |
                                                   | (restricted)  |  |  (scanner_jobs)  |
                                                   +---------------+  +------------------+
                                                                               |
                                                                               v
                                                                      +------------------+
                                                                      |  egress-proxy    |
                                                                      | (Squid allowlist)|
                                                                      +------------------+
```

| Service | Role | Default Host Port |
|---|---|---|
| `web` | Next.js 15 frontend UI + `/guide` | `3010` (`3000` in container) |
| `api` | Fastify 5 REST API + SSE live log stream | `4000` |
| `worker` | BullMQ scan worker, hardened container runner, DefectDojo sync | — |
| `postgres` | PostgreSQL 16 (Drizzle ORM) | — |
| `redis` | Redis 7 (BullMQ queue + SSE Pub/Sub) | — |
| `docker-proxy` | Restricted Docker Socket Proxy | — |
| `egress-proxy` | Squid outbound domain allowlist proxy | — |
| `defectdojo-*` *(profile: `dev-dojo`)* | Optional local DefectDojo stack | `8081` |
| `sonarqube` *(profile: `dev-sonar`)* | Optional local SonarQube Community Edition | `9000` |

---

## Quick Start (Docker Compose)

### Prerequisites
- **Docker Engine 24+** and **Docker Compose v2** (`docker compose`)
- **Git**

### 1. Clone and configure environment

```bash
git clone https://github.com/Tichakon/SentinelCI.git security
cd security
cp .env.example .env
```

Set `VAULT_MASTER_KEY` and `JWT_SECRET` in `.env` before starting. Run this once for each value:

```bash
openssl rand -hex 32
```

> **Note:** Any folder name works. See [`docs/DEPLOYMENT.md`](./docs/DEPLOYMENT.md) for production secrets (`VAULT_MASTER_KEY`, `JWT_SECRET`, `POSTGRES_PASSWORD`).

### 2. Build and start services

```bash
# Core stack (connects to external DefectDojo / SonarQube)
docker compose up -d --build

# Or include local DefectDojo and/or SonarQube for testing
docker compose --profile dev-dojo up -d --build
docker compose --profile dev-sonar up -d --build
```

### 3. Push the database schema

```bash
docker compose run --rm -T -w /app/packages/db api npx drizzle-kit push --force
docker compose restart api worker
```

### 4. Verify and open the app

```bash
curl -s http://localhost:4000/api/health
```

Open **http://localhost:3010** in your browser (in-app user guide is available at **http://localhost:3010/guide**).

---

## Repository Structure

```text
.
├── apps/
│   ├── api/                 # Fastify REST API, auth, SSE logs, DefectDojo report export
│   ├── web/                 # Next.js 15 App Router UI & content/USER_GUIDE.md
│   └── worker/              # BullMQ worker, hardened Docker runner, artifacts, disk cleanup
├── packages/
│   ├── db/                  # Drizzle ORM PostgreSQL schema & AES-256-GCM vault crypto
│   ├── pipeline-core/       # .gitlab-ci.yml parser, include/extends resolver, policy checks
│   └── report-summary/      # SARIF/Semgrep/Trivy/Gitleaks/SonarQube parsers & EOL detector
├── infra/
│   ├── docker/              # api.Dockerfile, worker.Dockerfile, web.Dockerfile
│   └── egress-proxy/        # Squid configuration & dynamic allowlist reloader
├── docs/
│   └── DEPLOYMENT.md        # Production deployment & operations guide (Thai)
├── docker-compose.yml
├── CHANGELOG.md
└── package.json
```

---

## Development & Verification

Run unit tests and TypeScript checks across all workspaces:

```bash
npm test
npm run typecheck
```

---

## Security Highlights

- Job containers never receive host Docker socket access, privileged mode, Linux capabilities, or writable root filesystems.
- Secrets are encrypted at rest with AES-256-GCM, masked before streaming to logs or files, and passed via Docker API request body (never query strings).
- API enforces per-user ownership checks, admin-only policy/template mutations, and SSRF protection (blocking loopback, link-local/IMDS, private/internal hosts, and DNS rebinding).

---

## Changelog & Releases

See [`CHANGELOG.md`](./CHANGELOG.md) for the full release history.
