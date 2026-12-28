import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { basename, join } from 'node:path';
import { Worker, type Job } from 'bullmq';
import { eq } from 'drizzle-orm';
import { Redis } from 'ioredis';
import {
  createDb,
  keepBackfillingProjectOwners,
  credentials,
  decryptSecret,
  projects,
  scanJobs,
  scans,
  systemPolicies,
  type Database,
  type DefectDojoConfig,
} from '@scanner/db';
import {
  parseGitLabCI,
  validatePipelinePolicy,
  type ParsedJob,
} from '@scanner/pipeline-core';
import {
  ScanArtifactCollector,
  type DojoImportItem,
} from './artifacts.js';
import { analyzeWorkspaceEol } from './eol-scan.js';
import { analyzeWorkspaceReadiness } from './readiness-scan.js';
import { safeGitClone } from './clone.js';
import { applyConcurrency } from './concurrency.js';
import { loadConfig, type WorkerConfig } from './config.js';
import {
  importToDefectDojo,
} from './defectdojo.js';
import { formatBytes, runWorkerDiskCleanup } from './disk-cleanup.js';
import {
  cleanupOrphanContainers,
  createDockerClient,
  maskSecrets,
  removeScanContainers,
  runJobContainer,
} from './runner.js';
import {
  ActiveScanRegistry,
  finalizeScanIfNotCancelled,
  insertScanFindingsInBatches,
  parseCancelMessage,
  isScanStartable,
  recoverStaleRunningScans,
  startScanIfQueued,
  resetScanJobsForRun,
  SCAN_CANCEL_CHANNEL,
} from './lifecycle.js';
import { loadPipelineYaml } from './pipeline-source.js';
import { describeScanSecrets, extractTokenFromPayload, resolveScanSecrets } from './scan-secrets.js';
import { resolveRetryIdentity, resolveScanIdentity, type DojoIdentity } from './scan-identity.js';
import { extractSonarQubeUrlFromLog } from './sonarqube.js';
import {
  planTrivyJob,
  TRIVY_DB_UPDATE_SCRIPT,
  TrivyDbStore,
  usesSharedTrivyDb,
} from './trivy-db.js';
import {
  createSafeLocalFileResolver,
} from './workspace-files.js';
import { makeWorkspaceWritable } from './workspace-permissions.js';
import type Docker from 'dockerode';

const SCANS_QUEUE_NAME = 'scans';
const DEFAULT_POLICY_KEY = 'default';
const ORPHAN_CLEANUP_INTERVAL_MS = 5 * 60 * 1000;
const DISK_CLEANUP_INTERVAL_MS = 60 * 60 * 1000;
const CONCURRENCY_CHECK_INTERVAL_MS = 10 * 1000;
const TRIVY_DB_UPDATE_TIMEOUT_SEC = 10 * 60;
const DOJO_MANIFEST_FILENAME = 'dojo-manifest.json';

interface ScanJobPayload {
  scanId: string;
  action?: 'run' | 'retry-dojo';
}

interface DojoManifest {
  scanId: string;
  repoUrl: string;
  /** Missing in manifests written before issue 046. */
  identity?: DojoIdentity;
  branch: string;
  commitSha?: string;
  items: DojoImportItem[];
}

function scanLogsChannel(scanId: string): string {
  return `scan-logs:${scanId}`;
}

async function publishEvent(
  redisPub: Redis,
  scanId: string,
  payload: Record<string, unknown>,
): Promise<void> {
  try {
    await redisPub.publish(
      scanLogsChannel(scanId),
      JSON.stringify({
        scanId,
        timestamp: new Date().toISOString(),
        ...payload,
      }),
    );
  } catch {
    // Best-effort event publishing
  }
}

function sanitizeFileSegment(input: string): string {
  return input.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 120) || 'job';
}

async function resolveDefectDojoToken(
  db: Database,
  dojoConfig: DefectDojoConfig,
  vaultMasterKey: string,
): Promise<string | undefined> {
  if (!dojoConfig.credentialId) {
    return undefined;
  }
  const [cred] = await db
    .select()
    .from(credentials)
    .where(eq(credentials.id, dojoConfig.credentialId))
    .limit(1);

  if (!cred) {
    return undefined;
  }

  try {
    const plaintext = decryptSecret(cred.encryptedPayload, vaultMasterKey);
    return extractTokenFromPayload(plaintext);
  } catch {
    return undefined;
  }
}

async function syncItemsToDefectDojo(
  db: Database,
  dojoConfig: DefectDojoConfig,
  vaultMasterKey: string,
  defectdojoPublicUrl: string,
  manifest: DojoManifest & { identity: DojoIdentity },
  redisPub: Redis,
): Promise<string | undefined> {
  if (!dojoConfig.enabled || !dojoConfig.url || manifest.items.length === 0) {
    return undefined;
  }

  const apiToken = await resolveDefectDojoToken(db, dojoConfig, vaultMasterKey);
  if (!apiToken) {
    throw new Error('DefectDojo is enabled but API token credential could not be resolved');
  }

  let engagementUrl: string | undefined;
  for (const item of manifest.items) {
    await publishEvent(redisPub, manifest.scanId, {
      type: 'log',
      jobName: 'defectdojo',
      stream: 'stdout',
      chunk: `Uploading ${item.relativePath} (${item.scanType}) to DefectDojo...\n`,
    });

    const result = await importToDefectDojo(
      {
        url: dojoConfig.url,
        publicUrl: defectdojoPublicUrl,
        apiToken,
        productName: dojoConfig.productName,
      },
      {
        repoUrl: manifest.repoUrl,
        identity: manifest.identity,
        scanId: manifest.scanId,
        filePath: item.filePath,
        scanType: item.scanType,
        tool: item.tool,
        branch: manifest.branch,
        commitSha: manifest.commitSha,
      },
    );
    engagementUrl = result.engagementUrl;
  }

  return engagementUrl;
}

function orderJobsByStage(stages: string[], jobs: ParsedJob[]): ParsedJob[] {
  const stageIndex = new Map<string, number>();
  stages.forEach((stage, idx) => stageIndex.set(stage, idx));

  return [...jobs].sort((a, b) => {
    const aIdx = stageIndex.get(a.stage) ?? Number.MAX_SAFE_INTEGER;
    const bIdx = stageIndex.get(b.stage) ?? Number.MAX_SAFE_INTEGER;
    return aIdx - bIdx;
  });
}

async function isScanCancelled(db: Database, scanId: string): Promise<boolean> {
  const [row] = await db
    .select({ status: scans.status })
    .from(scans)
    .where(eq(scans.id, scanId))
    .limit(1);
  return !row || row.status === 'cancelled';
}

/** The update runs in a container with the same restrictions as any scan job. */
function createTrivyDbStore(config: WorkerConfig, docker: Docker): TrivyDbStore | undefined {
  const volumeName = config.trivyDbVolumeName;
  if (!volumeName) {
    return undefined;
  }
  return new TrivyDbStore({
    dir: config.trivyDbDir,
    download: async (subpath) => {
      const result = await runJobContainer({
        docker,
        dockerProxyHost: config.dockerProxyHost,
        egressProxyUrl: config.egressProxyUrl,
        networkName: config.jobNetworkName,
        scanId: 'trivy-db-update',
        jobName: 'trivy-db-update',
        image: config.trivyDbImage,
        entrypoint: [''],
        workspaceDir: join(config.trivyDbDir, subpath),
        workspaceVolumeName: volumeName,
        workspaceSubpath: subpath,
        script: TRIVY_DB_UPDATE_SCRIPT,
        timeoutSec: TRIVY_DB_UPDATE_TIMEOUT_SEC,
      });
      if (result.exitCode !== 0) {
        const reason = result.timedOut ? 'timed out' : `exit code ${result.exitCode}`;
        throw new Error(`${reason}: ${result.log.trim().slice(-500)}`);
      }
      console.log('[worker] Trivy database updated');
    },
    onError: (message) => console.error(`[worker] Trivy database update failed: ${message}`),
  });
}

async function handleRunScan(
  scanId: string,
  config: WorkerConfig,
  db: Database,
  docker: Docker,
  redisPub: Redis,
  activeScans: ActiveScanRegistry,
  trivyDb: TrivyDbStore | undefined,
): Promise<void> {
  const [scan] = await db
    .select()
    .from(scans)
    .where(eq(scans.id, scanId))
    .limit(1);

  if (!scan || scan.status === 'cancelled') {
    return;
  }

  if (!isScanStartable(scan.status)) {
    console.warn(
      `[worker] Skipping scan ${scanId}: status is "${scan.status}" (not queued). ` +
        'A redelivered job after a worker restart does not re-run an interrupted scan.',
    );
    return;
  }

  const started = await startScanIfQueued(db, scanId);
  if (!started) {
    return;
  }

  await publishEvent(redisPub, scanId, {
    type: 'status',
    status: 'running',
  });

  const controller = activeScans.register(scanId);
  let workspaceDir: string | undefined;
  let secretsToMask: string[] = [];

  const checkCancelled = async (): Promise<boolean> =>
    controller.signal.aborted || isScanCancelled(db, scanId);

  try {
    const [policyRow] = await db
      .select()
      .from(systemPolicies)
      .where(eq(systemPolicies.key, DEFAULT_POLICY_KEY))
      .limit(1);

    const resolvedSecrets = await resolveScanSecrets(db, {
      vaultMasterKey: config.vaultMasterKey,
      scanOwnerId: scan.createdBy,
      projectId: scan.projectId,
      scanCredentialId: scan.credentialId,
      dojoCredentialId: policyRow?.defectdojoConfig?.credentialId,
    });
    secretsToMask = resolvedSecrets.secretsToMask;

    // Resolved once, so every job and the upload use the same names even if the project is edited
    const identity = await resolveScanIdentity(db, scan);
    if (!identity.stored) {
      console.warn(
        `[worker] Project ${scan.projectId} has no DefectDojo/SonarQube identity yet and may share one with another project. Run assign-external-identity (docs/DEPLOYMENT.md).`,
      );
    }

    await mkdir(config.workspacesDir, { recursive: true });
    workspaceDir = await mkdtemp(
      join(config.workspacesDir, `scanner-ws-${scanId.slice(0, 8)}-`),
    );
    await makeWorkspaceWritable(workspaceDir);
    const workspaceSubpath = basename(workspaceDir);

    await publishEvent(redisPub, scanId, {
      type: 'log',
      jobName: 'clone',
      stream: 'stdout',
      chunk: `Cloning ${scan.repoUrl} (branch: ${scan.branch})...\n`,
    });

    const secretsNotice = describeScanSecrets(resolvedSecrets);

    const ignorePaths = scan.ignorePaths ?? [];
    if (ignorePaths.length > 0) {
      await publishEvent(redisPub, scanId, {
        type: 'log',
        jobName: 'clone',
        stream: 'stdout',
        chunk: `Ignore paths (not checked out, not scanned): ${ignorePaths.join(', ')}\n`,
      });
    }

    const { commitSha } = await safeGitClone(
      scan.repoUrl,
      scan.branch,
      workspaceDir,
      resolvedSecrets.gitCreds,
      { ignorePaths },
    );

    if (await checkCancelled()) {
      await publishEvent(redisPub, scanId, {
        type: 'status',
        status: 'cancelled',
      });
      return;
    }

    await db
      .update(scans)
      .set({ commitSha })
      .where(eq(scans.id, scanId));

    try {
      const eolReport = await analyzeWorkspaceEol(workspaceDir, 180);
      await db
        .update(scans)
        .set({ eolReportJson: eolReport })
        .where(eq(scans.id, scanId));
      await publishEvent(redisPub, scanId, {
        type: 'log',
        jobName: 'clone',
        stream: 'stdout',
        chunk: `EOL/EOS check completed: ${eolReport.counts.eol} EOL, ${eolReport.counts.eosSoon} EOS soon (<=180d), ${eolReport.counts.supported} supported, ${eolReport.counts.unknown} unknown.\n`,
      });
    } catch (eolErr) {
      console.warn(
        `[worker] scan=${scanId} EOL/EOS analysis skipped:`,
        eolErr instanceof Error ? eolErr.message : String(eolErr),
      );
    }

    try {
      const readiness = await analyzeWorkspaceReadiness(workspaceDir);
      await db
        .update(scans)
        .set({ readinessReportJson: readiness })
        .where(eq(scans.id, scanId));
      await publishEvent(redisPub, scanId, {
        type: 'log',
        jobName: 'clone',
        stream: 'stdout',
        chunk: `Project readiness check completed: ${readiness.counts.important} important, ${readiness.counts.recommended} recommended, ${readiness.counts.pass} passed.\n`,
      });
    } catch (readinessErr) {
      console.warn(
        `[worker] scan=${scanId} project readiness check skipped:`,
        readinessErr instanceof Error ? readinessErr.message : String(readinessErr),
      );
    }

    const rawYaml = await loadPipelineYaml(db, scan, workspaceDir);
    const pipeline = parseGitLabCI(rawYaml, {
      resolveLocalFile: createSafeLocalFileResolver(workspaceDir),
    });

    await db
      .update(scans)
      .set({ mergedYaml: pipeline.mergedYaml })
      .where(eq(scans.id, scanId));

    const resourceLimits = policyRow?.resourceLimits ?? {};
    const maxJobTimeoutSec = resourceLimits.timeoutSeconds ?? 600;
    const imageAllowlist = policyRow?.imageAllowlist ?? [];

    const policyValidation = validatePipelinePolicy(pipeline, {
      imageAllowlist,
      maxJobTimeoutSec,
      allowPrivileged: false,
    });

    if (!policyValidation.allowed) {
      throw new Error(
        `Pipeline blocked by security policy: ${policyValidation.violations.join('; ')}`,
      );
    }

    const orderedJobs = orderJobsByStage(pipeline.stages, pipeline.jobs);
    const jobRecordIds = await resetScanJobsForRun(db, scanId, orderedJobs);

    const scanArtifactsDir = join(config.artifactsDir, scanId);
    const logsDir = join(scanArtifactsDir, 'logs');
    const reportsDir = join(scanArtifactsDir, 'reports');
    await mkdir(logsDir, { recursive: true });

    const artifactCollector = new ScanArtifactCollector();
    let pipelineFailed = false;
    let firstFailureMessage: string | undefined;
    let sonarqubeUrl: string | undefined;

    for (const parsedJob of orderedJobs) {
      if (await checkCancelled()) {
        await publishEvent(redisPub, scanId, {
          type: 'status',
          status: 'cancelled',
        });
        return;
      }

      const jobRowId = jobRecordIds.get(parsedJob.name);
      if (!parsedJob.image?.name) {
        continue;
      }

      if (jobRowId) {
        await db
          .update(scanJobs)
          .set({ status: 'running', startedAt: new Date() })
          .where(eq(scanJobs.id, jobRowId));
      }

      await publishEvent(redisPub, scanId, {
        type: 'job_status',
        jobName: parsedJob.name,
        stage: parsedJob.stage,
        status: 'running',
      });

      const mergedEnv: Record<string, string> = {
        ...resolvedSecrets.scannerEnv,
        ...pipeline.variables,
        ...parsedJob.variables,
        CI: 'true',
        CI_COMMIT_SHA: commitSha,
        CI_COMMIT_BRANCH: scan.branch,
        CI_PROJECT_NAME: identity.displayName,
        CI_PROJECT_PATH_SLUG: identity.projectSlug,
        CI_JOB_NAME: parsedJob.name,
        CI_JOB_STAGE: parsedJob.stage,
      };

      const jobTimeoutSec = Math.min(
        parsedJob.timeoutSec ?? maxJobTimeoutSec,
        maxJobTimeoutSec,
      );

      const sharedTrivyDb =
        trivyDb &&
        usesSharedTrivyDb({
          image: parsedJob.image.name,
          commands: [...parsedJob.beforeScript, ...parsedJob.script, ...parsedJob.afterScript],
          env: mergedEnv,
        });
      const trivyDbVersion = sharedTrivyDb ? await trivyDb.acquire(controller.signal) : undefined;
      const trivyPlan = sharedTrivyDb ? planTrivyJob(trivyDbVersion) : undefined;

      // Repeated per job: job logs are stored, while live events before the page opens are lost
      const jobNotice = secretsNotice + (trivyPlan?.notice ?? '');
      await publishEvent(redisPub, scanId, {
        type: 'log',
        jobName: parsedJob.name,
        stream: 'stdout',
        chunk: jobNotice,
      });

      const result = await runJobContainer({
        docker,
        dockerProxyHost: config.dockerProxyHost,
        egressProxyUrl: config.egressProxyUrl,
        networkName: config.jobNetworkName,
        scanId,
        jobName: parsedJob.name,
        image: parsedJob.image.name,
        entrypoint: parsedJob.image.entrypoint,
        workspaceDir,
        workspaceVolumeName: config.workspaceVolumeName,
        workspaceSubpath,
        ...(trivyDbVersion && config.trivyDbVolumeName
          ? {
              trivyDb: {
                volumeName: config.trivyDbVolumeName,
                subpath: trivyDbVersion.subpath,
              },
            }
          : {}),
        beforeScript: [...(trivyPlan?.beforeScript ?? []), ...parsedJob.beforeScript],
        script: parsedJob.script,
        afterScript: [...parsedJob.afterScript, ...(trivyPlan?.afterScript ?? [])],
        env: { ...mergedEnv, ...trivyPlan?.env },
        memoryMb: resourceLimits.memoryMb ?? 1024,
        cpuLimit: resourceLimits.cpuLimit ?? 1,
        timeoutSec: jobTimeoutSec,
        secretsToMask,
        redisPub,
        abortSignal: controller.signal,
      });

      const logPath = join(
        logsDir,
        `${sanitizeFileSegment(parsedJob.name)}.log`,
      );
      await writeFile(logPath, jobNotice + result.log, 'utf8');

      if (result.cancelled || (await checkCancelled())) {
        if (jobRowId) {
          await db
            .update(scanJobs)
            .set({
              status: 'cancelled',
              exitCode: result.exitCode,
              logPath,
              finishedAt: new Date(),
            })
            .where(eq(scanJobs.id, jobRowId));
        }

        await publishEvent(redisPub, scanId, {
          type: 'job_status',
          jobName: parsedJob.name,
          stage: parsedJob.stage,
          status: 'cancelled',
          exitCode: result.exitCode,
          timedOut: false,
        });

        await publishEvent(redisPub, scanId, {
          type: 'status',
          status: 'cancelled',
        });
        return;
      }

      if (!sonarqubeUrl) {
        const extractedUrl = extractSonarQubeUrlFromLog(
          result.log,
          config.sonarqubePublicUrl,
          resolvedSecrets.scannerEnv.SONAR_HOST_URL,
        );
        if (extractedUrl) {
          sonarqubeUrl = extractedUrl;
        }
      }

      const jobSucceeded = result.exitCode === 0 && !result.timedOut;
      const jobStatus = jobSucceeded ? 'completed' : 'failed';

      if (jobRowId) {
        await db
          .update(scanJobs)
          .set({
            status: jobStatus,
            exitCode: result.exitCode,
            logPath,
            finishedAt: new Date(),
          })
          .where(eq(scanJobs.id, jobRowId));
      }

      await publishEvent(redisPub, scanId, {
        type: 'job_status',
        jobName: parsedJob.name,
        stage: parsedJob.stage,
        status: jobStatus,
        exitCode: result.exitCode,
        timedOut: result.timedOut,
      });

      if (parsedJob.artifactsPaths.length > 0) {
        const jobExtracted = await artifactCollector.extract(
          workspaceDir,
          parsedJob.artifactsPaths,
          reportsDir,
        );
        if (jobExtracted.files.length > 0) {
          await publishEvent(redisPub, scanId, {
            type: 'artifacts_updated',
            jobName: parsedJob.name,
            count: jobExtracted.files.length,
          });
        }
      }

      if (!jobSucceeded && !parsedJob.allowFailure) {
        pipelineFailed = true;
        firstFailureMessage = result.timedOut
          ? `Job "${parsedJob.name}" timed out after ${jobTimeoutSec}s`
          : `Job "${parsedJob.name}" failed with exit code ${result.exitCode}`;
        break;
      }
    }

    if (await checkCancelled()) {
      await publishEvent(redisPub, scanId, {
        type: 'status',
        status: 'cancelled',
      });
      return;
    }

    const extracted = artifactCollector.getSummary();

    await insertScanFindingsInBatches(db, scanId, extracted.findings);

    const manifest = {
      scanId,
      repoUrl: scan.repoUrl,
      identity: { productName: identity.productName, engagementTag: identity.engagementTag },
      branch: scan.branch,
      commitSha,
      items: extracted.dojoItems,
    };
    await writeFile(
      join(scanArtifactsDir, DOJO_MANIFEST_FILENAME),
      JSON.stringify(manifest, null, 2),
      'utf8',
    );

    let engagementUrl: string | undefined;
    let dojoError: string | undefined;
    const dojoConfig = policyRow?.defectdojoConfig ?? {};
    if (dojoConfig.enabled && dojoConfig.url && extracted.dojoItems.length > 0) {
      try {
        engagementUrl = await syncItemsToDefectDojo(
          db,
          dojoConfig,
          config.vaultMasterKey,
          config.defectdojoPublicUrl,
          manifest,
          redisPub,
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        dojoError = maskSecrets(msg, secretsToMask);
        await publishEvent(redisPub, scanId, {
          type: 'log',
          jobName: 'defectdojo',
          stream: 'stderr',
          chunk: `DefectDojo sync failed: ${dojoError}\n`,
        });
      }
    }

    const finalStatus = pipelineFailed ? 'failed' : 'completed';
    const finalError =
      firstFailureMessage ?? (dojoError ? `DefectDojo sync error: ${dojoError}` : null);

    const finalized = await finalizeScanIfNotCancelled(db, scanId, {
      status: finalStatus,
      summaryCountsJson: extracted.counts,
      reportedTools: extracted.tools,
      defectdojoEngagementUrl: engagementUrl ?? null,
      sonarqubeUrl: sonarqubeUrl ?? null,
      errorMessage: finalError,
      finishedAt: new Date(),
    });

    if (!finalized) {
      return;
    }

    await publishEvent(redisPub, scanId, {
      type: 'status',
      status: finalStatus,
      summaryCounts: extracted.counts,
      defectdojoEngagementUrl: engagementUrl ?? null,
      sonarqubeUrl: sonarqubeUrl ?? null,
    });
  } catch (err) {
    if (await checkCancelled()) {
      await publishEvent(redisPub, scanId, {
        type: 'status',
        status: 'cancelled',
      });
      return;
    }

    const rawMsg = err instanceof Error ? err.message : String(err);
    const safeMsg = maskSecrets(rawMsg, secretsToMask);

    const finalized = await finalizeScanIfNotCancelled(db, scanId, {
      status: 'failed',
      errorMessage: safeMsg,
      finishedAt: new Date(),
    });

    if (finalized) {
      await publishEvent(redisPub, scanId, {
        type: 'status',
        status: 'failed',
        error: safeMsg,
      });
    }
  } finally {
    activeScans.unregister(scanId, controller);
    await removeScanContainers(docker, scanId).catch(() => {
      // Best-effort container cleanup
    });
    if (workspaceDir) {
      await rm(workspaceDir, { recursive: true, force: true }).catch(() => {
        // Best-effort workspace cleanup
      });
    }
  }
}

async function handleRetryDojo(
  scanId: string,
  config: WorkerConfig,
  db: Database,
  redisPub: Redis,
): Promise<void> {
  const [scan] = await db
    .select()
    .from(scans)
    .where(eq(scans.id, scanId))
    .limit(1);

  if (!scan) {
    return;
  }

  const [policyRow] = await db
    .select()
    .from(systemPolicies)
    .where(eq(systemPolicies.key, DEFAULT_POLICY_KEY))
    .limit(1);

  const dojoConfig = policyRow?.defectdojoConfig ?? {};
  if (!dojoConfig.enabled || !dojoConfig.url) {
    throw new Error('DefectDojo integration is not enabled or configured');
  }

  const manifestPath = join(config.artifactsDir, scanId, DOJO_MANIFEST_FILENAME);
  const rawManifest = await readFile(manifestPath, 'utf8');
  const saved = JSON.parse(rawManifest) as DojoManifest;
  const manifest = { ...saved, identity: await resolveRetryIdentity(db, scan, saved.identity) };

  const engagementUrl = await syncItemsToDefectDojo(
    db,
    dojoConfig,
    config.vaultMasterKey,
    config.defectdojoPublicUrl,
    manifest,
    redisPub,
  );

  if (engagementUrl) {
    await db
      .update(scans)
      .set({
        defectdojoEngagementUrl: engagementUrl,
        errorMessage: null,
      })
      .where(eq(scans.id, scanId));

    await publishEvent(redisPub, scanId, {
      type: 'dojo_synced',
      defectdojoEngagementUrl: engagementUrl,
    });
  }
}

async function main(): Promise<void> {
  const config = loadConfig();
  const { db, pool } = createDb(config.databaseUrl);
  // Also done by the api; without it a scan queued right after an upgrade would get no secrets
  await keepBackfillingProjectOwners(db, (message) => console.log(`[worker] ${message}`));
  const docker = createDockerClient(config.dockerProxyHost);

  const workerConnection = new Redis(config.redisUrl, {
    maxRetriesPerRequest: null,
  });
  const redisPub = new Redis(config.redisUrl, {
    maxRetriesPerRequest: null,
  });
  const redisCancelSub = new Redis(config.redisUrl, {
    maxRetriesPerRequest: null,
  });
  redisCancelSub.on('error', (err) => {
    console.error('[worker] Redis cancel subscriber error:', err.message);
  });

  const activeScans = new ActiveScanRegistry();
  const trivyDb = createTrivyDbStore(config, docker);
  const pruneTrivyDb = (): void => {
    void trivyDb?.prune().catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[worker] Trivy database cleanup error: ${msg}`);
    });
  };
  pruneTrivyDb();

  redisCancelSub.on('message', (channel: string, message: string) => {
    if (channel !== SCAN_CANCEL_CHANNEL) {
      return;
    }
    const cancelScanId = parseCancelMessage(message);
    if (!cancelScanId) {
      return;
    }
    activeScans.cancel(cancelScanId);
    void removeScanContainers(docker, cancelScanId).catch(() => {
      // Best-effort immediate container termination on cancel
    });
  });
  await redisCancelSub.subscribe(SCAN_CANCEL_CHANNEL);

  // Recover any scans left stuck in 'running' from an earlier worker crash/restart
  try {
    const recoveredCount = await recoverStaleRunningScans(db, docker);
    if (recoveredCount > 0) {
      console.warn(`[worker] Recovered ${recoveredCount} stale running scan(s) on startup`);
    }
  } catch (err) {
    console.error(
      '[worker] Failed to recover stale running scans on startup:',
      err instanceof Error ? err.message : String(err),
    );
  }

  // Sweep orphan workspaces left behind by a prior crash/kill and enforce artifact retention
  const logDiskCleanup = (
    phase: string,
    res: Awaited<ReturnType<typeof runWorkerDiskCleanup>>,
  ): void => {
    if (res.workspaces.removedCount > 0) {
      console.log(
        `[worker] Disk cleanup (${phase}): removed ${res.workspaces.removedCount} orphan workspace(s), reclaimed ${formatBytes(res.workspaces.reclaimedBytes)}`,
      );
    }
    if (res.artifacts.removedCount > 0) {
      console.log(
        `[worker] Disk cleanup (${phase}): removed ${res.artifacts.removedCount} expired artifact dir(s), reclaimed ${formatBytes(res.artifacts.reclaimedBytes)}`,
      );
    }
    for (const err of [...res.workspaces.errors, ...res.artifacts.errors]) {
      console.error(`[worker] Disk cleanup (${phase}) error: ${err}`);
    }
  };

  try {
    const startupDiskRes = await runWorkerDiskCleanup({
      db,
      workspacesDir: config.workspacesDir,
      artifactsDir: config.artifactsDir,
      workspaceMaxAgeMs: 0,
      artifactRetentionDays: config.artifactRetentionDays,
    });
    logDiskCleanup('startup', startupDiskRes);
  } catch (err) {
    console.error(
      '[worker] Failed to run startup disk cleanup:',
      err instanceof Error ? err.message : String(err),
    );
  }

  const readMaxConcurrent = async () => {
    const [policy] = await db
      .select({ limits: systemPolicies.resourceLimits })
      .from(systemPolicies)
      .where(eq(systemPolicies.key, DEFAULT_POLICY_KEY))
      .limit(1);
    return policy?.limits?.maxConcurrentScans;
  };
  // Known before the first job is taken, so a restart never starts too many scans
  const initial = { concurrency: config.workerConcurrency };
  await applyConcurrency(initial, readMaxConcurrent, config.workerConcurrency);

  const worker = new Worker<ScanJobPayload>(
    SCANS_QUEUE_NAME,
    async (job: Job<ScanJobPayload>) => {
      const { scanId, action } = job.data;
      if (!scanId) {
        return;
      }

      if (job.name === 'retry-dojo' || action === 'retry-dojo') {
        await handleRetryDojo(scanId, config, db, redisPub);
        return;
      }

      await handleRunScan(scanId, config, db, docker, redisPub, activeScans, trivyDb);
    },
    {
      connection: workerConnection,
      concurrency: initial.concurrency,
    },
  );

  worker.on('failed', (job, err) => {
    console.error(
      `[worker] Job ${job?.id ?? 'unknown'} (${job?.name ?? 'unknown'}) failed:`,
      err.message,
    );
  });

  worker.on('completed', (job) => {
    console.log(`[worker] Job ${job.id} (${job.name}) completed`);
  });

  // Follow the Max Concurrent setting without a restart
  const concurrencyTimer = setInterval(
    () => void applyConcurrency(worker, readMaxConcurrent, config.workerConcurrency),
    CONCURRENCY_CHECK_INTERVAL_MS,
  );
  concurrencyTimer.unref();

  // Periodic orphan container cleanup every 5 minutes
  const cleanupTimer = setInterval(() => {
    void cleanupOrphanContainers(docker)
      .then((count) => {
        if (count > 0) {
          console.log(`[worker] Cleaned up ${count} orphan scan container(s)`);
        }
      })
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`[worker] Orphan container cleanup error: ${msg}`);
      });
  }, ORPHAN_CLEANUP_INTERVAL_MS);
  cleanupTimer.unref();

  // Periodic disk cleanup (orphan workspaces + artifact retention) every hour
  const diskCleanupTimer = setInterval(() => {
    pruneTrivyDb();
    void runWorkerDiskCleanup({
      db,
      workspacesDir: config.workspacesDir,
      artifactsDir: config.artifactsDir,
      workspaceMaxAgeMs: config.workspaceOrphanMaxAgeHours * 60 * 60 * 1000,
      artifactRetentionDays: config.artifactRetentionDays,
    })
      .then((res) => logDiskCleanup('periodic', res))
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`[worker] Periodic disk cleanup error: ${msg}`);
      });
  }, DISK_CLEANUP_INTERVAL_MS);
  diskCleanupTimer.unref();

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    console.log(`[worker] Received ${signal}, shutting down...`);
    clearInterval(concurrencyTimer);
    clearInterval(cleanupTimer);
    clearInterval(diskCleanupTimer);
    await worker.close();
    try {
      await redisCancelSub.unsubscribe(SCAN_CANCEL_CHANNEL);
    } catch {
      // Ignore during shutdown
    }
    redisCancelSub.disconnect();
    workerConnection.disconnect();
    redisPub.disconnect();
    await pool.end();
    process.exit(0);
  };

  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });

  console.log(
    `[worker] Listening on queue "${SCANS_QUEUE_NAME}" (concurrency=${config.workerConcurrency})`,
  );
}

main().catch((err: unknown) => {
  console.error(`[worker] Cannot start: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
