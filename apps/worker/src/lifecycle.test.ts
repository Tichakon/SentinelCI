import type Docker from 'dockerode';
import { scanFindings, scanJobs, scans, type Database } from '@scanner/db';
import { describe, expect, it, vi } from 'vitest';
import {
  ActiveScanRegistry,
  finalizeScanIfNotCancelled,
  insertScanFindingsInBatches,
  parseCancelMessage,
  isScanStartable,
  recoverStaleRunningScans,
  resetScanJobsForRun,
  startScanIfQueued,
  SCAN_FINDINGS_BATCH_SIZE,
} from './lifecycle.js';

describe('insertScanFindingsInBatches', () => {
  it('deletes existing findings and inserts large finding sets in batches of <= 500 rows', async () => {
    const deleteCalls: unknown[] = [];
    const insertedBatches: Array<Array<Record<string, unknown>>> = [];

    const fakeDb = {
      delete: (table: unknown) => ({
        where: async (cond: unknown) => {
          deleteCalls.push({ table, cond });
        },
      }),
      insert: (table: unknown) => ({
        values: async (rows: Array<Record<string, unknown>>) => {
          expect(table).toBe(scanFindings);
          insertedBatches.push(rows);
        },
      }),
    } as unknown as Database;

    const total = 10_000;
    const findings = Array.from({ length: total }, (_, idx) => ({
      tool: 'semgrep',
      severity: 'medium' as const,
      title: `Finding #${idx}`,
      filePath: `src/file-${idx}.ts`,
      line: idx + 1,
      ruleId: 'rule-1',
      description: 'desc',
    }));

    await insertScanFindingsInBatches(fakeDb, 'scan-1', findings);

    expect(deleteCalls).toHaveLength(1);
    expect(insertedBatches.length).toBe(Math.ceil(total / SCAN_FINDINGS_BATCH_SIZE));
    for (const batch of insertedBatches) {
      expect(batch.length).toBeLessThanOrEqual(SCAN_FINDINGS_BATCH_SIZE);
      // 8 columns per row -> always well below PostgreSQL's 65,535 bind parameter limit
      expect(batch.length * 8).toBeLessThan(65_535);
    }
    const insertedTotal = insertedBatches.reduce((sum, b) => sum + b.length, 0);
    expect(insertedTotal).toBe(total);
  });

  it('still deletes existing findings when findings array is empty', async () => {
    const deleteWhere = vi.fn(async () => undefined);
    const insertValues = vi.fn(async () => undefined);
    const fakeDb = {
      delete: () => ({ where: deleteWhere }),
      insert: () => ({ values: insertValues }),
    } as unknown as Database;

    await insertScanFindingsInBatches(fakeDb, 'scan-empty', []);

    expect(deleteWhere).toHaveBeenCalledTimes(1);
    expect(insertValues).not.toHaveBeenCalled();
  });
});

describe('recoverStaleRunningScans', () => {
  it('marks stale running scans and their running/pending jobs as failed and removes containers', async () => {
    const updatedTables: Array<{ table: unknown; values: Record<string, unknown> }> = [];
    const fakeDb = {
      select: () => ({
        from: (table: unknown) => ({
          where: async () => {
            if (table === scans) {
              return [{ id: 'stale-scan-1' }, { id: 'stale-scan-2' }];
            }
            return [];
          },
        }),
      }),
      update: (table: unknown) => ({
        set: (values: Record<string, unknown>) => ({
          where: async () => {
            updatedTables.push({ table, values });
          },
        }),
      }),
    } as unknown as Database;

    const removeContainers = vi.fn(async () => 1);
    const recovered = await recoverStaleRunningScans(
      fakeDb,
      {} as Docker,
      removeContainers,
    );

    expect(recovered).toBe(2);
    expect(removeContainers).toHaveBeenCalledTimes(2);
    expect(removeContainers).toHaveBeenCalledWith(expect.anything(), 'stale-scan-1');
    expect(removeContainers).toHaveBeenCalledWith(expect.anything(), 'stale-scan-2');

    const jobUpdates = updatedTables.filter((u) => u.table === scanJobs);
    const scanUpdates = updatedTables.filter((u) => u.table === scans);
    expect(jobUpdates).toHaveLength(2);
    expect(scanUpdates).toHaveLength(2);
    for (const u of scanUpdates) {
      expect(u.values.status).toBe('failed');
      expect(String(u.values.errorMessage)).toContain('worker restart');
      expect(u.values.finishedAt).toBeInstanceOf(Date);
    }
  });
});

describe('finalizeScanIfNotCancelled', () => {
  it('returns false when scan was already cancelled (0 rows updated by conditional SQL)', async () => {
    const fakeDb = {
      update: () => ({
        set: () => ({
          where: () => ({
            returning: async () => [],
          }),
        }),
      }),
    } as unknown as Database;

    const updated = await finalizeScanIfNotCancelled(fakeDb, 'scan-cancelled', {
      status: 'completed',
      finishedAt: new Date(),
    });
    expect(updated).toBe(false);
  });

  it('returns true when scan row is updated', async () => {
    const fakeDb = {
      update: () => ({
        set: () => ({
          where: () => ({
            returning: async () => [{ id: 'scan-ok' }],
          }),
        }),
      }),
    } as unknown as Database;

    const updated = await finalizeScanIfNotCancelled(fakeDb, 'scan-ok', {
      status: 'completed',
      finishedAt: new Date(),
    });
    expect(updated).toBe(true);
  });
});

describe('resetScanJobsForRun', () => {
  it('clears previous scan_jobs rows before inserting fresh ones on retry', async () => {
    const events: string[] = [];
    let seq = 0;

    const fakeDb = {
      delete: (table: unknown) => ({
        where: async () => {
          expect(table).toBe(scanJobs);
          events.push('delete');
        },
      }),
      insert: (table: unknown) => ({
        values: (val: Record<string, unknown>) => ({
          returning: async () => {
            expect(table).toBe(scanJobs);
            seq += 1;
            events.push(`insert:${String(val.jobName)}:${String(val.jobOrder)}`);
            return [{ id: `job-id-${seq}` }];
          },
        }),
      }),
    } as unknown as Database;

    const map = await resetScanJobsForRun(fakeDb, 'scan-retry', [
      { name: 'semgrep', stage: 'sast', image: { name: 'semgrep/semgrep:latest' } },
      { name: 'trivy', stage: 'sca', image: { name: 'aquasec/trivy:latest' } },
      { name: 'gitleaks', stage: 'secrets', image: { name: 'zricethezav/gitleaks:latest' } },
    ]);

    expect(events).toEqual([
      'delete',
      'insert:semgrep:0',
      'insert:trivy:1',
      'insert:gitleaks:2',
    ]);
    expect(map.get('semgrep')).toBe('job-id-1');
    expect(map.get('trivy')).toBe('job-id-2');
    expect(map.get('gitleaks')).toBe('job-id-3');
  });
});

describe('ActiveScanRegistry & parseCancelMessage', () => {
  it('aborts registered scan controller when cancelled and cleans up on unregister', () => {
    const registry = new ActiveScanRegistry();
    const controller = registry.register('scan-123');
    expect(controller.signal.aborted).toBe(false);

    expect(registry.cancel('scan-123')).toBe(true);
    expect(controller.signal.aborted).toBe(true);

    registry.unregister('scan-123', controller);
    expect(registry.cancel('scan-123')).toBe(false);
  });

  it('parses valid cancel payload JSON and ignores invalid payloads', () => {
    expect(parseCancelMessage(JSON.stringify({ scanId: 'abc-123' }))).toBe('abc-123');
    expect(parseCancelMessage('not-json')).toBeNull();
    expect(parseCancelMessage(JSON.stringify({}))).toBeNull();
  });
});

describe('isScanStartable (no automatic re-run after worker restart)', () => {
  it('only a freshly queued scan may be started by a queue delivery', () => {
    expect(isScanStartable('queued')).toBe(true);
  });

  it.each(['running', 'failed', 'completed', 'cancelled', 'unknown'])(
    'does not start a scan whose status is %s (e.g. redelivered stalled job after restart recovery)',
    (status) => {
      expect(isScanStartable(status)).toBe(false);
    },
  );
});

describe('startScanIfQueued', () => {
  it('returns true when the queued scan was moved to running', async () => {
    const fakeDb = {
      update: () => ({
        set: () => ({
          where: () => ({ returning: async () => [{ id: 'scan-1' }] }),
        }),
      }),
    } as unknown as Database;

    await expect(startScanIfQueued(fakeDb, 'scan-1')).resolves.toBe(true);
  });

  it('returns false when no queued row matched (already failed by restart recovery, running, or cancelled)', async () => {
    const fakeDb = {
      update: () => ({
        set: () => ({
          where: () => ({ returning: async () => [] }),
        }),
      }),
    } as unknown as Database;

    await expect(startScanIfQueued(fakeDb, 'scan-2')).resolves.toBe(false);
  });
});
