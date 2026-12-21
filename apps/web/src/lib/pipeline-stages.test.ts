import { describe, expect, it } from 'vitest';
import type { ScanJobRecord } from './api';
import { computeStageStatus, groupJobsByStage } from './pipeline-stages';

function makeJob(overrides: Partial<ScanJobRecord>): ScanJobRecord {
  return {
    id: overrides.id ?? 'job-id',
    scanId: overrides.scanId ?? 'scan-1',
    stage: overrides.stage ?? 'sast',
    jobName: overrides.jobName ?? 'semgrep',
    jobOrder: overrides.jobOrder,
    image: overrides.image ?? 'returntocorp/semgrep:latest',
    status: overrides.status ?? 'pending',
    exitCode: overrides.exitCode ?? null,
    logPath: null,
    startedAt: null,
    finishedAt: null,
  };
}

describe('pipeline-stages', () => {
  it('groups jobs by stage in deterministic jobOrder even if input array is shuffled', () => {
    const jobs = [
      makeJob({ id: '3', stage: 'report', jobName: 'merge-report', jobOrder: 3, status: 'pending' }),
      makeJob({ id: '2', stage: 'sast', jobName: 'semgrep-html', jobOrder: 1, status: 'running' }),
      makeJob({ id: '1', stage: 'sast', jobName: 'semgrep-sast', jobOrder: 0, status: 'success', exitCode: 0 }),
      makeJob({ id: '4', stage: 'sca', jobName: 'trivy-fs', jobOrder: 2, status: 'pending' }),
    ];

    const groups = groupJobsByStage(jobs);
    expect(groups.map((g) => g.stage)).toEqual(['sast', 'sca', 'report']);
    expect(groups[0]?.jobs.map((j) => j.jobName)).toEqual(['semgrep-sast', 'semgrep-html']);
    expect(groups[0]?.status).toBe('running');
    expect(groups[0]?.completedCount).toBe(1);
    expect(groups[0]?.totalCount).toBe(2);
    expect(groups[1]?.status).toBe('pending');
    expect(groups[2]?.status).toBe('pending');
  });

  it('computes aggregate stage status with priority running > failed > cancelled > success > pending', () => {
    expect(
      computeStageStatus([
        makeJob({ status: 'failed' }),
        makeJob({ status: 'running' }),
      ]),
    ).toBe('running');

    expect(
      computeStageStatus([
        makeJob({ status: 'success' }),
        makeJob({ status: 'failed' }),
      ]),
    ).toBe('failed');

    expect(
      computeStageStatus([
        makeJob({ status: 'success' }),
        makeJob({ status: 'cancelled' }),
      ]),
    ).toBe('cancelled');

    expect(
      computeStageStatus([
        makeJob({ status: 'success' }),
        makeJob({ status: 'completed' }),
      ]),
    ).toBe('success');

    expect(
      computeStageStatus([
        makeJob({ status: 'success' }),
        makeJob({ status: 'pending' }),
      ]),
    ).toBe('pending');
  });
});
