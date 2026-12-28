# Changelog

All notable changes to **SentinelCI** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Security
- A scan receives only the scanner secrets selected for its project, and only those its creator owns or has been given access to; the DefectDojo integration token is never passed to scan jobs (issues 035, 036).
- Self-service registration is closed after the first (admin) account unless `ALLOW_REGISTRATION=true`.
- Sessions are checked against the database: deleting an account or changing a password ends its existing sessions.
- Sign-in, registration and password changes are rate limited (HTTP 429 with `Retry-After`), and response time no longer reveals which emails have an account (issue 037).
- Sessions end after 7 days.
- `api` and `worker` refuse to start with a missing or published `VAULT_MASTER_KEY` / `JWT_SECRET`.
- `postgres`, `redis` and `docker-proxy` no longer declare host ports.
- Vulnerable dependencies are upgraded: `@fastify/jwt` 10, `drizzle-orm` 0.45, `next` 15.5.31, `zod` 4, `bullmq` 6 and `vitest` 5, with overrides for `postcss`, `dompurify`, `esbuild` and `uuid` (issues 038, 040).
- Image and egress allowlists accept at most 1,000 entries of 512 characters each.
- The YAML editor is served by the `web` app instead of a public CDN, so it also works without internet access, and uses a patched `dompurify`.

### Added
- Admins can reset another user's password in `/settings`; it ends the user's sessions and lifts a sign-in lock. `reset-password` script for a server whose only admin is locked out (issue 047).
- Scheduled scans, daily or weekly in a chosen time zone. They run with the access of whoever last saved the schedule and stop, with a reason, when that access is gone. The default time zone is a setting (issue 048).
- Comparison with the previous successful scan of the same branch: new, unchanged and fixed findings (issue 044).
- Notifications per project by webhook, Microsoft Teams (Workflows) and email, for failed scans, new critical or high findings, or every scan. New settings `WEB_PUBLIC_URL`, `SMTP_*`, `NOTIFY_INTERNAL_HOSTS` and `NOTIFY_EMAIL_DOMAINS`, and a `dev-mail` profile with Mailpit for testing (issue 049).
- User matrix and requirement spec in `docs/`, and a user guide organised by task.
- Shared projects: owners add members by email as owner, editor or viewer; a project can have several owners, and admins can manage every project. A scan still uses only the credentials and secrets its starter may use. Adds the `project_members` table (issue 045).
- Project readiness card on the scan result page: missing lockfile, unpinned Python packages, committed `.env`, missing `.gitignore` and `.dockerignore`. Advisory only; adds the `scans.readiness_report_json` column (issue 010).
- Scanner secret selection per project, and sharing of a scanner secret with individual members by an admin. Two selected secrets cannot set the same variable (issues 036, 013).
- User management for admins, self-service password change, and claiming of ownerless credentials in `/settings`.
- `rotate-vault-key` script to change `VAULT_MASTER_KEY` without losing stored credentials, and the `TRUST_PROXY` and `ALLOW_INSECURE_DEFAULTS` settings.

### Changed
- Deleting an account no longer deletes its projects; an admin appoints a new owner when none is left. Project groups are personal to each member (issue 045).

### Fixed
- The Max Concurrent setting now limits how many scans run at once, up to `WORKER_CONCURRENCY`, without a restart (issue 042).
- Projects no longer share a DefectDojo engagement or SonarQube key, which let one project's scan close the findings of another. Each project gets fixed names when it is created, independent of its display name; with a Default Product Name, engagements are separated per project. Adds `projects.defectdojo_product_name` and `projects.sonar_project_slug` (issue 046).
- Members can scan with a YAML override. The YAML is stored with the scan instead of as a shared template, and "scan again" restores it (issue 041).
- Scans work from a checkout folder of any name: the job network and workspace volume follow the Compose project name, without setting `JOB_NETWORK_NAME` / `WORKSPACE_VOLUME_NAME` (issue 012).
- The DefectDojo credential test works for accounts that are not superusers, and tells a rejected token from missing permission (issue 019).
- The scan result and guide pages no longer scroll sideways on phones when a repository URL, branch or code sample is long.

### Changed
- Trivy jobs share one vulnerability database, mounted read-only and updated by the worker once a day, instead of downloading about 157 MB per scan. Existing templates work unchanged; the new `trivy_db` volume takes about 2 GB (issue 011).
- The default pipeline builds the Gitleaks HTML report with `python:3.12-alpine` instead of the Semgrep image. Existing templates are not changed; edit `gitleaks-html` in `/templates` to match (issue 014).

### Upgrade notes
- Run `drizzle-kit push` **before** starting the new `api`, with the commands in `docs/DEPLOYMENT.md` section 9: this version adds three tables and columns in `scans` and `system_policies`.
- A Max Concurrent value saved earlier takes effect now. If it is lower than `WORKER_CONCURRENCY`, fewer scans run at once than before.
- **Before updating**, set a private `JWT_SECRET` (32+ characters) and `VAULT_MASTER_KEY` in `.env`. If the vault still uses the default key, follow "Changing VAULT_MASTER_KEY" in `docs/DEPLOYMENT.md`; replacing it directly makes stored credentials unreadable.
- Behind a reverse proxy, set `TRUST_PROXY`.
- Everyone must sign in again once.
- After `drizzle-kit push`, run `bind-existing-secrets` once so existing projects keep their owner's scanner secrets (see `docs/DEPLOYMENT.md`). New projects start with none. Members who use SonarQube need their own `SONAR_TOKEN` credential or one shared by an admin.
- Admins should claim any scanner secret marked as ownerless; until then no scan receives it.
- After `drizzle-kit push`, review and then apply `assign-external-identity` once so existing projects continue in the DefectDojo product and SonarQube project they already use (see `docs/DEPLOYMENT.md`).

## [1.1.0] - 2026-12-22

### Added
- **Default Pipeline Template & Policy Seed:** Fresh deployments now seed a default security pipeline template and policy allowlists automatically (issue 030).
- **Deterministic Stage & Job Ordering:** Pipeline Stages & Jobs render in a stable order with a stage-level connector diagram (issue 031).
- **Project Repository Links & Dashboard Paging:** Repository links open in a new tab, the dashboard supports pagination, and the View Details layout wraps correctly on narrow screens (issue 032).
- **Searchable Branch Picker:** The branch picker supports instant search and keyboard navigation (issue 033).

### Fixed
- **SSE Log Formatting:** Log and status events in the live stream are formatted for display instead of showing raw JSON (#020).
- **Semgrep Fingerprint Normalization:** Duplicate or placeholder Semgrep fingerprints are normalized before DefectDojo import.

## [1.0.0] - 2026-12-22

First stable release of **SentinelCI** — a standalone `.gitlab-ci.yml` security scanning platform running isolated Docker job containers with live logs, read-only report summaries, and DefectDojo / SonarQube integrations.

### Added
- **Core Platform & Pipeline Engine**
  - Monorepo with Next.js 15 web app (`apps/web`), Fastify 5 API (`apps/api`), BullMQ worker (`apps/worker`), PostgreSQL + Drizzle ORM (`packages/db`), GitLab CI parser/resolver/policy validator (`packages/pipeline-core`), and read-only report parsers (`packages/report-summary`).
  - Support for `.gitlab-ci.yml` `include: local`, `extends`, stages, variables, Monaco YAML editor, and Starter / Git-synced Templates Manager (`/templates`) with search, filter, duplicate/fork, and delete lifecycle.
  - Built-in Thai User Guide rendered live at `/guide` (`apps/web/content/USER_GUIDE.md`) and Deployment Guide (`docs/DEPLOYMENT.md`).
- **Hardened Sandbox & Egress Control**
  - Isolated Docker job execution via `tecnativa/docker-socket-proxy` (`Privileged: false`, `CapDrop: ALL`, `no-new-privileges`, `ReadonlyRootfs: true`).
  - Dynamic Squid Egress Allowlist synchronization from `/settings` to `egress-proxy` with atomic reload (`squid -k parse && squid -k reconfigure`) and optional `EGRESS_INTERNAL_HOSTS`.
- **Projects, Groups & Git Integration**
  - Automatic project grouping by Git URL (`/projects`, `/projects/[id]`) with Project Groups, filter pills, and dashboard summaries based on each project's latest completed scan.
  - Bulk repository import from GitHub, GitLab, and self-hosted Git providers (up to 2,000 repos with instant search and auto-grouping by namespace).
  - Clone `ignorePaths` support via Git sparse-checkout for skipping problematic or oversized paths.
- **Credentials Vault**
  - AES-256-GCM encrypted credential storage supporting Git PAT, Git SSH keys, DefectDojo tokens, and scanner secrets, with dynamic form modal, rotation, connection testing, usage checks, and expiration metadata.
- **Live Logs, Artifacts, Report Summary & EOL/EOS**
  - Real-time SSE job log streaming with automatic secret masking (`[MASKED]`).
  - Incremental per-job artifact extraction (`artifacts_updated` SSE event), artifact downloads, and sandboxed `.html` report preview.
  - Read-only parsers for SARIF 2.1.0, Semgrep JSON, Trivy JSON (vulnerabilities, misconfigurations, secrets), Gitleaks JSON, and SonarQube issues.
  - Offline **EOL / EOS detection** for 26 runtimes, Docker base images, and frameworks using `endoflife.date` snapshots.
- **DefectDojo & SonarQube Integrations**
  - Automatic DefectDojo `/api/v2/import-scan/` sync (including SonarQube Generic Findings Import with deduplication) and local `dev-dojo` Compose profile.
  - Engagement Report export in **HTML**, **PDF**, and **CSV** (with pagination, XSS escaping, and CSV formula injection protection).
  - Local `dev-sonar` SonarQube Community Edition Compose profile with automatic SonarQube link extraction.
- **Operations & Disk Maintenance**
  - Automatic orphan workspace cleanup (`WORKSPACE_ORPHAN_MAX_AGE_HOURS`) on worker startup and hourly intervals, plus optional artifact retention (`ARTIFACT_RETENTION_DAYS`) that preserves each project's latest completed scan.

### Security
- **Sandbox & Network Hardening:** Separated `scanner_jobs` (`internal: true`) network so job containers can only reach `egress-proxy` (and `sonarqube` when `dev-sonar` is enabled), never `docker-proxy`, PostgreSQL, Redis, or API.
- **Symlink & Policy Protection:** Enforced `realpathSync` checks to block symlink traversal in `.gitlab-ci.yml` and `include: local`, and closed policy bypasses in global `pipeline.variables`, `image.entrypoint`, `imageAllowlist` wildcards, and `ignorePaths`.
- **API Ownership & SSRF Protection:** Added per-user ownership enforcement across scans, artifacts, credentials, projects, and reports, admin-only template mutations, and comprehensive SSRF guards blocking loopback, link-local/IMDS, private/internal hosts, embedded URL credentials, and DNS rebinding.
- **Secret Leak Prevention:** Fixed `docker-modem` container creation to pass `Env` in the request body instead of query strings so scan secrets never appear in `docker-proxy` logs.

### Fixed
- **Queue, Cancel & Template Sync Reliability:** Converted `template-sources/:id/sync` to transactional upsert preserving template UUIDs, implemented active scan cancellation via Redis + `AbortSignal`, added worker startup recovery for stale running scans, guarded against circular symlinks during artifact extraction, batched finding inserts, fixed SSE subscriber cleanup leaks, and fixed POSIX `sh` `set -e` handling with `after_script`.
- **Report Parser Accuracy & Web UX:** Added Trivy `Secrets` parsing with secret redaction, skipped `PASS` misconfigurations, handled clean Trivy reports, hardened EOL prototype/version parsing and SARIF type checks, cleared dangling DefectDojo credential references on delete, installed `openssh-client` in `api`/`worker` images for `git_ssh`, and fixed modal/branch/SSE edge cases in the web UI.

[Unreleased]: https://github.com/Tichakon/SentinelCI/compare/v1.1.0...HEAD
[1.1.0]: https://github.com/Tichakon/SentinelCI/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/Tichakon/SentinelCI/releases/tag/v1.0.0
