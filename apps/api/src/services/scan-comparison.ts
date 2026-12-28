import { and, desc, eq, inArray, isNotNull, lt } from 'drizzle-orm';
import { scanFindings, scans, type Database } from '@scanner/db';
import { compareFindings, type MissingTool } from '@scanner/report-summary';

type Scan = typeof scans.$inferSelect;
type Finding = typeof scanFindings.$inferSelect;
export type FindingStatus = 'new' | 'existing' | 'uncompared';
export type ComparisonWarning = 'pipeline_changed' | 'ignore_paths_changed';

export interface ScanComparison {
  baseline: { id: string; createdAt: Date; commitSha: string | null };
  counts: { new: number; existing: number; fixed: number; uncompared: number };
  /** Status of every finding of the scan, by finding id. */
  statuses: Record<string, FindingStatus>;
  added: Finding[];
  fixed: Finding[];
  missingTools: MissingTool[];
  /** Tools compared with a scan before the baseline, which lacked their complete report. */
  olderTools: Array<{ tool: string; scanId: string }>;
  warnings: ComparisonWarning[];
}

const pathsKey = (paths: string[] | null) => JSON.stringify([...(paths ?? [])].sort());

const OLDER_SCANS = 30;
const reportsOf = (scan: Pick<Scan, 'reportedTools'>, tool: string) =>
  (scan.reportedTools ?? []).filter((t) => t === tool);

/**
 * Compares a finished scan with the last successful one before it on the same project and branch.
 * Null when there is nothing to compare with. Both scans belong to one project, so whoever may
 * see the first may see the second.
 */
export async function compareWithPrevious(
  db: Pick<Database, 'select'>,
  scan: Scan,
): Promise<ScanComparison | null> {
  if (!scan.projectId || (scan.status !== 'completed' && scan.status !== 'failed')) {
    return null;
  }
  const [previous] = await db
    .select()
    .from(scans)
    .where(
      and(
        eq(scans.projectId, scan.projectId),
        eq(scans.branch, scan.branch),
        eq(scans.status, 'completed'),
        lt(scans.createdAt, scan.createdAt),
      ),
    )
    .orderBy(desc(scans.createdAt))
    .limit(1);
  // Results of another repository (the project's URL was changed) are not comparable
  if (!previous || previous.repoUrl.toLowerCase() !== scan.repoUrl.toLowerCase()) {
    return null;
  }

  const findings = await db
    .select()
    .from(scanFindings)
    .where(inArray(scanFindings.scanId, [scan.id, previous.id]));
  const current = {
    findings: findings.filter((f) => f.scanId === scan.id),
    reportedTools: scan.reportedTools,
  };
  let before = {
    findings: findings.filter((f) => f.scanId === previous.id),
    reportedTools: previous.reportedTools,
  };
  let result = compareFindings(current, before);

  // A job that failed once must not hide what is new: use the last scan with that tool's reports
  const olderTools: ScanComparison['olderTools'] = [];
  const lacking = result.missingTools.filter((m) => m.missingIn === 'previous');
  if (lacking.length > 0) {
    const older = await db
      .select({ id: scans.id, repoUrl: scans.repoUrl, reportedTools: scans.reportedTools })
      .from(scans)
      .where(
        and(
          eq(scans.projectId, scan.projectId),
          eq(scans.branch, scan.branch),
          eq(scans.status, 'completed'),
          lt(scans.createdAt, previous.createdAt),
          isNotNull(scans.reportedTools),
        ),
      )
      .orderBy(desc(scans.createdAt))
      .limit(OLDER_SCANS);
    for (const { tool } of lacking) {
      const wanted = reportsOf(scan, tool).length;
      const source = older.find(
        (s) =>
          s.repoUrl.toLowerCase() === scan.repoUrl.toLowerCase() &&
          wanted > 0 &&
          reportsOf(s, tool).length === wanted,
      );
      if (!source) {
        continue;
      }
      const earlier = await db
        .select()
        .from(scanFindings)
        .where(and(eq(scanFindings.scanId, source.id), eq(scanFindings.tool, tool)));
      before = {
        findings: [...before.findings.filter((f) => f.tool !== tool), ...earlier],
        reportedTools: [
          ...(before.reportedTools ?? []).filter((t) => t !== tool),
          ...reportsOf(source, tool),
        ],
      };
      olderTools.push({ tool, scanId: source.id });
    }
    result = compareFindings(current, before);
  }

  const statuses: Record<string, FindingStatus> = {};
  for (const f of result.added) statuses[f.id] = 'new';
  for (const f of result.existing) statuses[f.id] = 'existing';
  for (const f of result.uncompared) statuses[f.id] = 'uncompared';
  const warnings: ComparisonWarning[] = [];
  if (scan.mergedYaml !== previous.mergedYaml) warnings.push('pipeline_changed');
  if (pathsKey(scan.ignorePaths) !== pathsKey(previous.ignorePaths)) warnings.push('ignore_paths_changed');

  return {
    baseline: { id: previous.id, createdAt: previous.createdAt, commitSha: previous.commitSha },
    counts: {
      new: result.added.length,
      existing: result.existing.length,
      fixed: result.fixed.length,
      uncompared: result.uncompared.length,
    },
    statuses,
    added: result.added,
    fixed: result.fixed,
    missingTools: result.missingTools,
    olderTools,
    warnings,
  };
}
