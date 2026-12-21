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
  workerConcurrency: number;
  sonarqubePublicUrl: string;
  defectdojoPublicUrl: string;
}

export function loadConfig(): WorkerConfig {
  const rawConcurrency = process.env.WORKER_CONCURRENCY ?? '2';
  const workerConcurrency = Number.parseInt(rawConcurrency, 10);
  if (!Number.isFinite(workerConcurrency) || workerConcurrency < 1) {
    throw new Error(`Invalid WORKER_CONCURRENCY: ${rawConcurrency}`);
  }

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
    workerConcurrency,
    sonarqubePublicUrl:
      process.env.SONARQUBE_PUBLIC_URL?.trim() || 'http://localhost:9000',
    defectdojoPublicUrl:
      process.env.DEFECTDOJO_PUBLIC_URL?.trim() || 'http://localhost:8081',
  };
}
