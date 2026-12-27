import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { resolveVaultMasterKey } from '@scanner/db';

export interface WorkerConfig {
  databaseUrl: string;
  redisUrl: string;
  dockerProxyHost: string;
  egressProxyUrl: string;
  jobNetworkName: string;
  vaultMasterKey: string;
  artifactsDir: string;
  workspacesDir: string;
  workspaceVolumeName?: string;
  trivyDbDir: string;
  /** Unset: every Trivy job downloads its own database. */
  trivyDbVolumeName?: string;
  trivyDbImage: string;
  workerConcurrency: number;
  workspaceOrphanMaxAgeHours: number;
  artifactRetentionDays: number;
  sonarqubePublicUrl: string;
  defectdojoPublicUrl: string;
}

function parseNonNegativeNumber(
  raw: string | undefined,
  defaultValue: number,
  envName: string,
): number {
  if (raw === undefined || raw.trim() === '') {
    return defaultValue;
  }
  const parsed = Number.parseFloat(raw);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`Invalid ${envName}: ${raw}`);
  }
  return parsed;
}

export function loadConfig(): WorkerConfig {
  const rawConcurrency = process.env.WORKER_CONCURRENCY ?? '2';
  const workerConcurrency = Number.parseInt(rawConcurrency, 10);
  if (!Number.isFinite(workerConcurrency) || workerConcurrency < 1) {
    throw new Error(`Invalid WORKER_CONCURRENCY: ${rawConcurrency}`);
  }

  const workspaceOrphanMaxAgeHours = parseNonNegativeNumber(
    process.env.WORKSPACE_ORPHAN_MAX_AGE_HOURS,
    6,
    'WORKSPACE_ORPHAN_MAX_AGE_HOURS',
  );
  const artifactRetentionDays = parseNonNegativeNumber(
    process.env.ARTIFACT_RETENTION_DAYS,
    0,
    'ARTIFACT_RETENTION_DAYS',
  );

  return {
    databaseUrl:
      process.env.DATABASE_URL ??
      'postgres://scanner:scanner_dev_password@localhost:5432/gitlab_ci_scanner',
    redisUrl: process.env.REDIS_URL ?? 'redis://localhost:6379',
    dockerProxyHost: process.env.DOCKER_PROXY_HOST ?? 'http://127.0.0.1:2375',
    egressProxyUrl: process.env.EGRESS_PROXY_URL ?? 'http://egress-proxy:3128',
    jobNetworkName: process.env.JOB_NETWORK_NAME ?? 'security_scanner_jobs',
    vaultMasterKey: resolveVaultMasterKey(process.env),
    artifactsDir: resolve(
      process.env.ARTIFACTS_DIR ?? resolve(process.cwd(), 'artifacts'),
    ),
    workspacesDir: resolve(process.env.WORKSPACES_DIR ?? tmpdir()),
    workspaceVolumeName: process.env.WORKSPACE_VOLUME_NAME?.trim() || undefined,
    trivyDbDir: resolve(process.env.TRIVY_DB_DIR ?? '/app/trivy-db'),
    trivyDbVolumeName: process.env.TRIVY_DB_VOLUME_NAME?.trim() || undefined,
    trivyDbImage: process.env.TRIVY_DB_IMAGE?.trim() || 'aquasec/trivy:latest',
    workerConcurrency,
    workspaceOrphanMaxAgeHours,
    artifactRetentionDays,
    sonarqubePublicUrl:
      process.env.SONARQUBE_PUBLIC_URL?.trim() || 'http://localhost:9000',
    defectdojoPublicUrl:
      process.env.DEFECTDOJO_PUBLIC_URL?.trim() || 'http://localhost:8081',
  };
}
