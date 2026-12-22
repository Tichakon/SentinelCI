import type Docker from 'dockerode';
import { and, eq, inArray, ne } from 'drizzle-orm';
import { scanFindings, scanJobs, scans, type Database } from '@scanner/db';
import type { NormalizedFinding } from '@scanner/report-summary';
import { removeScanContainers } from './runner.js';

export const SCAN_CANCEL_CHANNEL = 'scan-cancel';
// 8 columns per scan_findings row -> 500 * 8 = 4,000 bind params (far below PostgreSQL's 65,535 limit)
export const SCAN_FINDINGS_BATCH_SIZE = 500;

export async function insertScanFindingsInBatches(
  db: Database,
  scanId: string,
  findings: NormalizedFinding[],
  batchSize = SCAN_FINDINGS_BATCH_SIZE,
): Promise<void> {
  await db.delete(scanFindings).where(eq(scanFindings.scanId, scanId));
  if (findings.length === 0) {
    return;
  }

  const size = Math.max(1, batchSize);
  for (let i = 0; i < findings.length; i += size) {
    const chunk = findings.slice(i, i + size);
    await db.insert(scanFindings).values(
      chunk.map((finding) => ({
        scanId,
        tool: finding.tool,
        severity: finding.severity,
        title: finding.title,
        filePath: finding.filePath ?? null,
        line: finding.line ?? null,
        ruleId: finding.ruleId ?? null,
        description: finding.description ?? null,
      })),
    );
  }
}

export async function recoverStaleRunningScans(
  db: Database,
  docker: Docker,
  removeContainers: (dockerClient: Docker, scanId: string) => Promise<number> = removeScanContainers,
): Promise<number> {
  const staleScans = await db
    .select({ id: scans.id })
    .from(scans)
    .where(eq(scans.status, 'running'));

  if (staleScans.length === 0) {
    return 0;
  }

  const now = new Date();
  for (const stale of staleScans) {
    await removeContainers(docker, stale.id).catch(() => {
      // Best-effort cleanup of leftover containers from previous worker instance
    });

    await db
      .update(scanJobs)
      .set({
        status: 'failed',
        finishedAt: now,
      })
      .where(
        and(
          eq(scanJobs.scanId, stale.id),
          inArray(scanJobs.status, ['running', 'pending']),
        ),
      );

    await db
      .update(scans)
      .set({
        status: 'failed',
        errorMessage: 'Scan interrupted by worker restart',
        finishedAt: now,
      })
      .where(and(eq(scans.id, stale.id), eq(scans.status, 'running')));
  }

  return staleScans.length;
}

export async function finalizeScanIfNotCancelled(
  db: Database,
  scanId: string,
  values: Partial<typeof scans.$inferInsert>,
): Promise<boolean> {
  const updated = await db
    .update(scans)
    .set(values)
    .where(and(eq(scans.id, scanId), ne(scans.status, 'cancelled')))
    .returning({ id: scans.id });

  return updated.length > 0;
}

/**
 * A queue delivery may only start a scan that is still `queued`.
 *
 * After a worker restart, `recoverStaleRunningScans` marks interrupted scans as
 * `failed`, but BullMQ re-delivers the stalled job. Starting it again would silently
 * resurrect a scan that was reported as interrupted (users must start a new scan).
 */
export function isScanStartable(status: string): boolean {
  return status === 'queued';
}

/** Atomically moves a `queued` scan to `running`. Returns false if it was not queued. */
export async function startScanIfQueued(db: Database, scanId: string): Promise<boolean> {
  const updated = await db
    .update(scans)
    .set({ status: 'running', startedAt: new Date(), errorMessage: null })
    .where(and(eq(scans.id, scanId), eq(scans.status, 'queued')))
    .returning({ id: scans.id });

  return updated.length > 0;
}

export interface JobSeed {
  name: string;
  stage: string;
  image?: { name: string };
}

export async function resetScanJobsForRun(
  db: Database,
  scanId: string,
  orderedJobs: JobSeed[],
): Promise<Map<string, string>> {
  // Remove any leftover rows from an earlier attempt (e.g. BullMQ stalled retry)
  await db.delete(scanJobs).where(eq(scanJobs.scanId, scanId));

  const jobRecordIds = new Map<string, string>();
  for (const [index, parsedJob] of orderedJobs.entries()) {
    const [inserted] = await db
      .insert(scanJobs)
      .values({
        scanId,
        stage: parsedJob.stage,
        jobName: parsedJob.name,
        jobOrder: index,
        image: parsedJob.image?.name ?? '',
        status: 'pending',
      })
      .returning({ id: scanJobs.id });

    if (inserted) {
      jobRecordIds.set(parsedJob.name, inserted.id);
    }
  }

  return jobRecordIds;
}

export class ActiveScanRegistry {
  private readonly controllers = new Map<string, AbortController>();

  register(scanId: string): AbortController {
    const controller = new AbortController();
    this.controllers.set(scanId, controller);
    return controller;
  }

  unregister(scanId: string, controller: AbortController): void {
    if (this.controllers.get(scanId) === controller) {
      this.controllers.delete(scanId);
    }
  }

  cancel(scanId: string): boolean {
    const controller = this.controllers.get(scanId);
    if (!controller) {
      return false;
    }
    controller.abort();
    return true;
  }
}

export function parseCancelMessage(raw: string): string | null {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (typeof parsed.scanId === 'string' && parsed.scanId.trim().length > 0) {
      return parsed.scanId.trim();
    }
    return null;
  } catch {
    return null;
  }
}
