import type { ScanJobRecord } from './api';

export type StageAggregateStatus =
  | 'running'
  | 'failed'
  | 'cancelled'
  | 'pending'
  | 'success';

export interface PipelineStageGroup {
  stage: string;
  status: StageAggregateStatus;
  completedCount: number;
  totalCount: number;
  jobs: ScanJobRecord[];
}

const COMPLETED_STATUSES = new Set(['success', 'completed', 'passed', 'failed', 'cancelled']);

export function computeStageStatus(jobs: ScanJobRecord[]): StageAggregateStatus {
  if (jobs.some((j) => j.status === 'running')) return 'running';
  if (jobs.some((j) => j.status === 'failed')) return 'failed';
  if (jobs.some((j) => j.status === 'cancelled')) return 'cancelled';
  if (
    jobs.length > 0 &&
    jobs.every((j) => j.status === 'success' || j.status === 'completed' || j.status === 'passed')
  ) {
    return 'success';
  }
  return 'pending';
}

/**
 * Group jobs by stage while preserving deterministic pipeline order
 * (sorted by `jobOrder`, falling back to original index if `jobOrder` is equal/missing).
 */
export function groupJobsByStage(jobs: ScanJobRecord[]): PipelineStageGroup[] {
  const indexed = jobs.map((job, idx) => ({ job, idx }));
  indexed.sort((a, b) => {
    const orderA = typeof a.job.jobOrder === 'number' ? a.job.jobOrder : a.idx;
    const orderB = typeof b.job.jobOrder === 'number' ? b.job.jobOrder : b.idx;
    if (orderA !== orderB) return orderA - orderB;
    return a.idx - b.idx;
  });

  const stageMap = new Map<string, ScanJobRecord[]>();
  const stageOrder: string[] = [];

  for (const { job } of indexed) {
    const stageName = job.stage || 'default';
    let list = stageMap.get(stageName);
    if (!list) {
      list = [];
      stageMap.set(stageName, list);
      stageOrder.push(stageName);
    }
    list.push(job);
  }

  return stageOrder.map((stage) => {
    const stageJobs = stageMap.get(stage) ?? [];
    const completedCount = stageJobs.filter((j) => COMPLETED_STATUSES.has(j.status)).length;
    return {
      stage,
      status: computeStageStatus(stageJobs),
      completedCount,
      totalCount: stageJobs.length,
      jobs: stageJobs,
    };
  });
}
