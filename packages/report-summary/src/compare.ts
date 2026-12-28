export interface ComparableFinding {
  tool: string;
  title: string;
  ruleId?: string | null;
  filePath?: string | null;
  line?: number | null;
}

export interface ComparisonSide<T extends ComparableFinding> {
  findings: T[];
  /**
   * One entry per report, so a tool may repeat. Null for scans made before this was recorded.
   */
  reportedTools: string[] | null;
}

export interface MissingTool {
  tool: string;
  missingIn: 'current' | 'previous';
}

export interface FindingsComparison<T extends ComparableFinding> {
  added: T[];
  existing: T[];
  fixed: T[];
  /** Current findings of tools that did not run before: neither new nor existing. */
  uncompared: T[];
  missingTools: MissingTool[];
}

/** Messages often contain values that change by themselves, such as versions or a complexity. */
const stableTitle = (f: ComparableFinding) =>
  f.ruleId ? f.title.replace(/\d+(\.\d+)*/g, '#') : f.title;

const keyOf = (f: ComparableFinding) =>
  JSON.stringify([f.tool, f.ruleId ?? null, f.filePath ?? null, stableTitle(f)]);

function groupByKey<T extends ComparableFinding>(findings: T[]): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const finding of findings) {
    const key = keyOf(finding);
    const group = groups.get(key);
    if (group) group.push(finding);
    else groups.set(key, [finding]);
  }
  return groups;
}

/** Number of reports by tool; null = it ran, but the number is not known. */
function coverageOf(side: ComparisonSide<ComparableFinding>): Map<string, number | null> {
  const coverage = new Map<string, number | null>(side.findings.map((f) => [f.tool, null]));
  for (const tool of new Set(side.reportedTools ?? [])) {
    coverage.set(tool, side.reportedTools!.filter((t) => t === tool).length);
  }
  return coverage;
}

/** Splits `items` into `count` that have a counterpart (same line first) and the rest. */
function splitMatched<T extends ComparableFinding>(items: T[], others: T[]): [T[], T[]] {
  const count = Math.min(items.length, others.length);
  const lines = others.map((o) => o.line ?? null);
  const sameLine: T[] = [];
  const moved: T[] = [];
  for (const item of items) {
    const at = lines.indexOf(item.line ?? null);
    if (at >= 0) {
      lines.splice(at, 1);
      sameLine.push(item);
    } else {
      moved.push(item);
    }
  }
  const ordered = [...sameLine, ...moved];
  return [ordered.slice(0, count), ordered.slice(count)];
}

/**
 * Compares two scans of the same branch. Findings are matched without their line, because editing
 * other code moves it. A tool that did not deliver the same number of reports on
 * both sides (a job failed, say) is never read as "fixed" or "new".
 */
export function compareFindings<T extends ComparableFinding>(
  current: ComparisonSide<T>,
  previous: ComparisonSide<T>,
): FindingsComparison<T> {
  const currentCoverage = coverageOf(current);
  const previousCoverage = coverageOf(previous);
  const missingTools: MissingTool[] = [];
  for (const tool of [...new Set([...currentCoverage.keys(), ...previousCoverage.keys()])].sort()) {
    const inCurrent = currentCoverage.has(tool) ? currentCoverage.get(tool)! : 0;
    const inPrevious = previousCoverage.has(tool) ? previousCoverage.get(tool)! : 0;
    // An unknown number matches any number of reports, but not their absence
    const comparable =
      inCurrent === null || inPrevious === null
        ? inCurrent !== 0 && inPrevious !== 0
        : inCurrent === inPrevious;
    if (!comparable) {
      const fewerNow = inCurrent === 0 || (inPrevious !== 0 && inCurrent! < inPrevious!);
      missingTools.push({ tool, missingIn: fewerNow ? 'current' : 'previous' });
    }
  }
  const missing = new Set(missingTools.map((m) => m.tool));

  const result: FindingsComparison<T> = {
    added: [],
    existing: [],
    fixed: [],
    uncompared: current.findings.filter((f) => missing.has(f.tool)),
    missingTools,
  };
  const now = groupByKey(current.findings.filter((f) => !missing.has(f.tool)));
  const before = groupByKey(previous.findings.filter((f) => !missing.has(f.tool)));
  for (const [key, items] of now) {
    const [matched, rest] = splitMatched(items, before.get(key) ?? []);
    result.existing.push(...matched);
    result.added.push(...rest);
  }
  for (const [key, items] of before) {
    result.fixed.push(...splitMatched(items, now.get(key) ?? [])[1]);
  }
  return result;
}
