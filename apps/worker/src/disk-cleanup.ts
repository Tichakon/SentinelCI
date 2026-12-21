import { lstat, readdir, realpath, rm } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import { inArray } from 'drizzle-orm';
import { scans, type Database } from '@scanner/db';

const WORKSPACE_DIR_PATTERN = /^scanner-ws-([a-f0-9]{8})-/i;
const SCAN_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_MEASURE_DEPTH = 32;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface WorkspaceCleanupOptions {
  workspacesDir: string;
  maxAgeMs: number;
  activeScanIds: Iterable<string>;
  now?: number;
}

export interface WorkspaceCleanupResult {
  removedCount: number;
  reclaimedBytes: number;
  removedNames: string[];
  errors: string[];
}

export interface ArtifactCleanupOptions {
  artifactsDir: string;
  retentionDays: number;
  activeScanIds: Iterable<string>;
  protectedScanIds: Iterable<string>;
  scanTimestamps: ReadonlyMap<string, Date>;
  now?: number;
}

export interface ArtifactCleanupResult {
  removedCount: number;
  reclaimedBytes: number;
  removedScanIds: string[];
  errors: string[];
}

export interface ScanRecordForRetention {
  id: string;
  projectId: string | null;
  status: string;
  finishedAt: Date | null;
  createdAt: Date;
}

function isWithinRoot(rootRealPath: string, candidateRealPath: string): boolean {
  const rel = relative(rootRealPath, candidateRealPath);
  if (rel === '') {
    return false;
  }
  return !rel.startsWith('..') && !isAbsolute(rel);
}

/**
 * Safely estimates total byte size of a directory without following symlinks.
 */
async function measureDirectoryBytes(
  dirPath: string,
  depth = 0,
): Promise<number> {
  if (depth > MAX_MEASURE_DEPTH) {
    return 0;
  }
  let total = 0;
  let entries;
  try {
    entries = await readdir(dirPath, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const childPath = join(dirPath, entry.name);
    let info;
    try {
      info = await lstat(childPath);
    } catch {
      continue;
    }
    if (info.isSymbolicLink()) {
      continue;
    }
    if (info.isDirectory()) {
      total += await measureDirectoryBytes(childPath, depth + 1);
    } else if (info.isFile()) {
      total += info.size;
    }
  }
  return total;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 B';
  }
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unitIdx = 0;
  while (value >= 1024 && unitIdx < units.length - 1) {
    value /= 1024;
    unitIdx += 1;
  }
  return unitIdx === 0 ? `${Math.round(value)} B` : `${value.toFixed(1)} ${units[unitIdx]}`;
}

export function selectLatestCompletedScanIdsByProject(
  rows: readonly ScanRecordForRetention[],
): string[] {
  const latestByProject = new Map<string, { id: string; ts: number }>();
  for (const row of rows) {
    if (row.status !== 'completed' || !row.projectId) {
      continue;
    }
    const ts = (row.finishedAt ?? row.createdAt).getTime();
    const existing = latestByProject.get(row.projectId);
    if (!existing || ts > existing.ts) {
      latestByProject.set(row.projectId, { id: row.id, ts });
    }
  }
  return Array.from(latestByProject.values(), (v) => v.id);
}

/**
 * Removes orphan `scanner-ws-<8hex>-*` directories under `workspacesDir`.
 * Safety guarantees:
 * - Only touches direct children matching `WORKSPACE_DIR_PATTERN`
 * - Never follows symlinks (uses `lstat` and skips symbolic links)
 * - Verifies `realpath` stays strictly inside `realpath(workspacesDir)`
 * - Skips any workspace whose 8-char scan prefix matches an active (`running`/`queued`) scan
 * - Skips any workspace newer than `maxAgeMs`
 */
export async function cleanupOrphanWorkspaces(
  options: WorkspaceCleanupOptions,
): Promise<WorkspaceCleanupResult> {
  const result: WorkspaceCleanupResult = {
    removedCount: 0,
    reclaimedBytes: 0,
    removedNames: [],
    errors: [],
  };

  let rootRealPath: string;
  try {
    rootRealPath = await realpath(options.workspacesDir);
  } catch {
    return result;
  }

  let entries;
  try {
    entries = await readdir(rootRealPath, { withFileTypes: true });
  } catch (err) {
    result.errors.push(err instanceof Error ? err.message : String(err));
    return result;
  }

  const activePrefixes = new Set<string>();
  for (const scanId of options.activeScanIds) {
    if (scanId.length >= 8) {
      activePrefixes.add(scanId.slice(0, 8).toLowerCase());
    }
  }

  const now = options.now ?? Date.now();
  const maxAgeMs = Math.max(0, options.maxAgeMs);

  for (const entry of entries) {
    const match = WORKSPACE_DIR_PATTERN.exec(entry.name);
    if (!match) {
      continue;
    }

    const prefix = match[1]!.toLowerCase();
    if (activePrefixes.has(prefix)) {
      continue;
    }

    const entryPath = join(rootRealPath, entry.name);
    let info;
    try {
      info = await lstat(entryPath);
    } catch {
      continue;
    }

    if (info.isSymbolicLink() || !info.isDirectory()) {
      continue;
    }

    let entryRealPath: string;
    try {
      entryRealPath = await realpath(entryPath);
    } catch {
      continue;
    }
    if (!isWithinRoot(rootRealPath, entryRealPath)) {
      continue;
    }

    if (now - info.mtimeMs < maxAgeMs) {
      continue;
    }

    try {
      const sizeBytes = await measureDirectoryBytes(entryRealPath);
      await rm(entryRealPath, { recursive: true, force: true });
      result.removedCount += 1;
      result.reclaimedBytes += sizeBytes;
      result.removedNames.push(entry.name);
    } catch (err) {
      result.errors.push(
        `${entry.name}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  return result;
}

/**
 * Removes expired `artifacts/<scanId>/` directories older than `retentionDays`.
 * Safety guarantees:
 * - No-op when `retentionDays <= 0`
 * - Only touches direct children whose name is a valid scan UUID
 * - Never follows symlinks and verifies `realpath` stays strictly inside `artifactsDir`
 * - Never deletes active scans (`running`/`queued`) or protected scans (latest completed per project)
 */
export async function cleanupExpiredArtifacts(
  options: ArtifactCleanupOptions,
): Promise<ArtifactCleanupResult> {
  const result: ArtifactCleanupResult = {
    removedCount: 0,
    reclaimedBytes: 0,
    removedScanIds: [],
    errors: [],
  };

  if (!Number.isFinite(options.retentionDays) || options.retentionDays <= 0) {
    return result;
  }

  let rootRealPath: string;
  try {
    rootRealPath = await realpath(options.artifactsDir);
  } catch {
    return result;
  }

  let entries;
  try {
    entries = await readdir(rootRealPath, { withFileTypes: true });
  } catch (err) {
    result.errors.push(err instanceof Error ? err.message : String(err));
    return result;
  }

  const activeSet = new Set<string>(options.activeScanIds);
  const protectedSet = new Set<string>(options.protectedScanIds);
  const now = options.now ?? Date.now();
  const maxAgeMs = options.retentionDays * DAY_MS;

  for (const entry of entries) {
    if (!SCAN_UUID_PATTERN.test(entry.name)) {
      continue;
    }
    const scanId = entry.name;
    if (activeSet.has(scanId) || protectedSet.has(scanId)) {
      continue;
    }

    const entryPath = join(rootRealPath, scanId);
    let info;
    try {
      info = await lstat(entryPath);
    } catch {
      continue;
    }

    if (info.isSymbolicLink() || !info.isDirectory()) {
      continue;
    }

    let entryRealPath: string;
    try {
      entryRealPath = await realpath(entryPath);
    } catch {
      continue;
    }
    if (!isWithinRoot(rootRealPath, entryRealPath)) {
      continue;
    }

    const refDate = options.scanTimestamps.get(scanId);
    const refMs = refDate ? refDate.getTime() : info.mtimeMs;
    if (now - refMs < maxAgeMs) {
      continue;
    }

    try {
      const sizeBytes = await measureDirectoryBytes(entryRealPath);
      await rm(entryRealPath, { recursive: true, force: true });
      result.removedCount += 1;
      result.reclaimedBytes += sizeBytes;
      result.removedScanIds.push(scanId);
    } catch (err) {
      result.errors.push(
        `${scanId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  return result;
}

/**
 * Convenience orchestrator used by the worker on startup and on its periodic timer.
 */
export async function runWorkerDiskCleanup(params: {
  db: Database;
  workspacesDir: string;
  artifactsDir: string;
  workspaceMaxAgeMs: number;
  artifactRetentionDays: number;
}): Promise<{
  workspaces: WorkspaceCleanupResult;
  artifacts: ArtifactCleanupResult;
}> {
  const activeRows = await params.db
    .select({ id: scans.id })
    .from(scans)
    .where(inArray(scans.status, ['queued', 'running']));
  const activeScanIds = activeRows.map((r) => r.id);

  const workspaces = await cleanupOrphanWorkspaces({
    workspacesDir: params.workspacesDir,
    maxAgeMs: params.workspaceMaxAgeMs,
    activeScanIds,
  });

  let artifacts: ArtifactCleanupResult = {
    removedCount: 0,
    reclaimedBytes: 0,
    removedScanIds: [],
    errors: [],
  };

  if (params.artifactRetentionDays > 0) {
    const allScanRows = await params.db
      .select({
        id: scans.id,
        projectId: scans.projectId,
        status: scans.status,
        finishedAt: scans.finishedAt,
        createdAt: scans.createdAt,
      })
      .from(scans);

    const protectedScanIds = selectLatestCompletedScanIdsByProject(allScanRows);
    const scanTimestamps = new Map<string, Date>();
    for (const row of allScanRows) {
      scanTimestamps.set(row.id, row.finishedAt ?? row.createdAt);
    }

    artifacts = await cleanupExpiredArtifacts({
      artifactsDir: params.artifactsDir,
      retentionDays: params.artifactRetentionDays,
      activeScanIds,
      protectedScanIds,
      scanTimestamps,
    });
  }

  return { workspaces, artifacts };
}
