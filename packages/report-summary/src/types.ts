export type Severity = 'critical' | 'high' | 'medium' | 'low' | 'info';

export interface NormalizedFinding {
  tool: string;
  severity: Severity;
  title: string;
  filePath?: string;
  line?: number;
  ruleId?: string;
  description?: string;
}

export interface SeverityCounts {
  critical: number;
  high: number;
  medium: number;
  low: number;
  info: number;
  total: number;
}

export interface ParsedReportSummary {
  defectDojoScanType: string;
  tool: string;
  /** Every tool in the report when it can hold several (SARIF runs), also those without findings. */
  tools?: string[];
  counts: SeverityCounts;
  findings: NormalizedFinding[];
  /**
   * Pre-built JSON for DefectDojo "Generic Findings Import" when the source format has no
   * DefectDojo parser that fits (e.g. SonarQube export). When set, the worker uploads this
   * content instead of the original artifact file.
   */
  dojoGenericJson?: string;
  /**
   * Pre-built normalized JSON payload to upload to DefectDojo under the native `defectDojoScanType`
   * instead of the raw artifact (e.g. Semgrep JSON Report with synthesized deterministic fingerprints
   * when Semgrep ran without login and emitted `"requires login"`). Keeps the original artifact untouched.
   */
  dojoUploadJson?: string;
  /**
   * Suffix appended to the artifact basename when writing `dojoUploadJson` (defaults to `.dojo-normalized.json`).
   */
  dojoUploadSuffix?: string;
}

export function computeSeverityCounts(findings: NormalizedFinding[]): SeverityCounts {
  const counts: SeverityCounts = {
    critical: 0,
    high: 0,
    medium: 0,
    low: 0,
    info: 0,
    total: findings.length,
  };

  for (const finding of findings) {
    counts[finding.severity] += 1;
  }

  return counts;
}
