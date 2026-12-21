import { mkdtemp, mkdir, rm, symlink, utimes, writeFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  cleanupExpiredArtifacts,
  cleanupOrphanWorkspaces,
  formatBytes,
  selectLatestCompletedScanIdsByProject,
} from './disk-cleanup.js';

const dirSymlinkType = process.platform === 'win32' ? 'junction' : 'dir';

async function exists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

describe('disk-cleanup', () => {
  let rootDir: string;
  let outsideDir: string;

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'sentinelci-disk-cleanup-'));
    outsideDir = await mkdtemp(join(tmpdir(), 'sentinelci-disk-outside-'));
  });

  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true });
    await rm(outsideDir, { recursive: true, force: true });
  });

  describe('cleanupOrphanWorkspaces', () => {
    it('removes only old orphan scanner-ws-* directories and preserves active, recent, and unrelated entries', async () => {
      const now = Date.now();
      const sevenHoursAgo = new Date(now - 7 * 60 * 60 * 1000);
      const oneHourAgo = new Date(now - 1 * 60 * 60 * 1000);

      const orphanDir = join(rootDir, 'scanner-ws-aaaaaaaa-1111');
      const activeDir = join(rootDir, 'scanner-ws-bbbbbbbb-2222');
      const recentDir = join(rootDir, 'scanner-ws-cccccccc-3333');
      const unrelatedDir = join(rootDir, 'other-folder');

      await mkdir(orphanDir, { recursive: true });
      await writeFile(join(orphanDir, 'repo.bin'), 'x'.repeat(2048));
      await utimes(orphanDir, sevenHoursAgo, sevenHoursAgo);

      await mkdir(activeDir, { recursive: true });
      await writeFile(join(activeDir, 'active.txt'), 'running');
      await utimes(activeDir, sevenHoursAgo, sevenHoursAgo);

      await mkdir(recentDir, { recursive: true });
      await writeFile(join(recentDir, 'recent.txt'), 'fresh');
      await utimes(recentDir, oneHourAgo, oneHourAgo);

      await mkdir(unrelatedDir, { recursive: true });
      await utimes(unrelatedDir, sevenHoursAgo, sevenHoursAgo);

      const result = await cleanupOrphanWorkspaces({
        workspacesDir: rootDir,
        maxAgeMs: 6 * 60 * 60 * 1000,
        activeScanIds: ['bbbbbbbb-0000-4000-8000-000000000001'],
        now,
      });

      expect(result.removedCount).toBe(1);
      expect(result.removedNames).toEqual(['scanner-ws-aaaaaaaa-1111']);
      expect(result.reclaimedBytes).toBeGreaterThanOrEqual(2048);
      expect(result.errors).toEqual([]);

      expect(await exists(orphanDir)).toBe(false);
      expect(await exists(activeDir)).toBe(true);
      expect(await exists(recentDir)).toBe(true);
      expect(await exists(unrelatedDir)).toBe(true);
    });

    it('never follows or deletes targets of symlinks pointing outside workspacesDir', async () => {
      const outsideFile = join(outsideDir, 'precious.txt');
      await writeFile(outsideFile, 'do-not-delete');

      const symlinkPath = join(rootDir, 'scanner-ws-deadbeef-link');
      await symlink(outsideDir, symlinkPath, dirSymlinkType);

      const result = await cleanupOrphanWorkspaces({
        workspacesDir: rootDir,
        maxAgeMs: 0,
        activeScanIds: [],
        now: Date.now() + 1000,
      });

      expect(result.removedCount).toBe(0);
      expect(await exists(outsideDir)).toBe(true);
      expect(await exists(outsideFile)).toBe(true);
    });
  });

  describe('cleanupExpiredArtifacts', () => {
    const oldScanId = '11111111-1111-4111-8111-111111111111';
    const latestScanId = '22222222-2222-4222-8222-222222222222';
    const activeScanId = '33333333-3333-4333-8333-333333333333';
    const freshScanId = '44444444-4444-4444-8444-444444444444';

    it('does nothing when retentionDays <= 0', async () => {
      const dir = join(rootDir, oldScanId);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'report.json'), '{}');

      const result = await cleanupExpiredArtifacts({
        artifactsDir: rootDir,
        retentionDays: 0,
        activeScanIds: [],
        protectedScanIds: [],
        scanTimestamps: new Map([[oldScanId, new Date(0)]]),
      });

      expect(result.removedCount).toBe(0);
      expect(result.reclaimedBytes).toBe(0);
      expect(await exists(dir)).toBe(true);
    });

    it('deletes expired artifacts while preserving latest completed per project, active scans, fresh scans, and symlinks', async () => {
      const now = Date.now();
      const fortyDaysAgo = new Date(now - 40 * 24 * 60 * 60 * 1000);
      const fiveDaysAgo = new Date(now - 5 * 24 * 60 * 60 * 1000);

      for (const id of [oldScanId, latestScanId, activeScanId, freshScanId]) {
        const d = join(rootDir, id);
        await mkdir(d, { recursive: true });
        await writeFile(join(d, 'report.json'), 'a'.repeat(1024));
      }

      const outsideFile = join(outsideDir, 'keep.txt');
      await writeFile(outsideFile, 'keep');
      const symlinkScanId = '55555555-5555-4555-8555-555555555555';
      await symlink(outsideDir, join(rootDir, symlinkScanId), dirSymlinkType);

      const nonUuidDir = join(rootDir, 'not-a-uuid');
      await mkdir(nonUuidDir, { recursive: true });

      const result = await cleanupExpiredArtifacts({
        artifactsDir: rootDir,
        retentionDays: 30,
        activeScanIds: [activeScanId],
        protectedScanIds: [latestScanId],
        scanTimestamps: new Map([
          [oldScanId, fortyDaysAgo],
          [latestScanId, fortyDaysAgo],
          [activeScanId, fortyDaysAgo],
          [freshScanId, fiveDaysAgo],
          [symlinkScanId, fortyDaysAgo],
        ]),
        now,
      });

      expect(result.removedCount).toBe(1);
      expect(result.removedScanIds).toEqual([oldScanId]);
      expect(result.reclaimedBytes).toBeGreaterThanOrEqual(1024);
      expect(result.errors).toEqual([]);

      expect(await exists(join(rootDir, oldScanId))).toBe(false);
      expect(await exists(join(rootDir, latestScanId))).toBe(true);
      expect(await exists(join(rootDir, activeScanId))).toBe(true);
      expect(await exists(join(rootDir, freshScanId))).toBe(true);
      expect(await exists(nonUuidDir)).toBe(true);
      expect(await exists(outsideFile)).toBe(true);
    });
  });

  describe('selectLatestCompletedScanIdsByProject', () => {
    it('returns the latest completed scan ID per project and ignores non-completed or unassigned scans', () => {
      const result = selectLatestCompletedScanIdsByProject([
        {
          id: 's1',
          projectId: 'p1',
          status: 'completed',
          finishedAt: new Date('2026-01-01T00:00:00Z'),
          createdAt: new Date('2026-01-01T00:00:00Z'),
        },
        {
          id: 's2',
          projectId: 'p1',
          status: 'completed',
          finishedAt: new Date('2026-02-01T00:00:00Z'),
          createdAt: new Date('2026-02-01T00:00:00Z'),
        },
        {
          id: 's3',
          projectId: 'p1',
          status: 'failed',
          finishedAt: new Date('2026-03-01T00:00:00Z'),
          createdAt: new Date('2026-03-01T00:00:00Z'),
        },
        {
          id: 's4',
          projectId: 'p2',
          status: 'completed',
          finishedAt: null,
          createdAt: new Date('2026-01-15T00:00:00Z'),
        },
        {
          id: 's5',
          projectId: null,
          status: 'completed',
          finishedAt: new Date('2026-04-01T00:00:00Z'),
          createdAt: new Date('2026-04-01T00:00:00Z'),
        },
      ]);

      expect(result.sort()).toEqual(['s2', 's4']);
    });
  });

  describe('formatBytes', () => {
    it('formats byte sizes cleanly', () => {
      expect(formatBytes(0)).toBe('0 B');
      expect(formatBytes(512)).toBe('512 B');
      expect(formatBytes(1024 * 1024)).toBe('1.0 MB');
    });
  });
});
